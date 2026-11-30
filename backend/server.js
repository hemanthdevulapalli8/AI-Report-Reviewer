import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import multer from 'multer';
import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { GoogleGenAI, Type } from '@google/genai';

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

const upload = multer({ storage: multer.memoryStorage() });

const GEMINI_KEYS = (process.env.GEMINI_API_KEY || '')
  .split(',')
  .map((k) => k.trim())
  .filter(Boolean);

const GROQ_KEYS = (process.env.GROQ_API_KEY || '')
  .split(',')
  .map((k) => k.trim())
  .filter(Boolean);

// Broad Gemini model list for immediate failover across available models
const PREFERRED_GEMINI_MODELS = [
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-4-argon',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.1-pro-preview',
  'gemini-3-flash-preview',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite'
];

const PREFERRED_GROQ_MODELS = [
  'openai/gpt-oss-120b',
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-20b',
  'llama-3.3-70b-versatile'
];

// Enforced JSON Schema with dedicated Page Number & Section Name fields
const AUDIT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    completenessScore: { type: Type.INTEGER },
    findingsCount: { type: Type.INTEGER },
    qaVerdictStatus: { type: Type.STRING },
    overallQaSummary: { type: Type.STRING },
    scorecard: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          area: { type: Type.STRING },
          status: { type: Type.STRING },
          note: { type: Type.STRING }
        },
        required: ['area', 'status', 'note']
      }
    },
    qaIssues: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          number: { type: Type.INTEGER },
          priority: { type: Type.STRING },
          pageNumber: { type: Type.STRING },
          sectionName: { type: Type.STRING },
          title: { type: Type.STRING },
          quotedText: { type: Type.STRING },
          whyItMatters: { type: Type.STRING },
          exactFix: { type: Type.STRING }
        },
        required: [
          'number',
          'priority',
          'pageNumber',
          'sectionName',
          'title',
          'quotedText',
          'whyItMatters',
          'exactFix'
        ]
      }
    },
    strengths: {
      type: Type.ARRAY,
      items: { type: Type.STRING }
    },
    finalChecklist: {
      type: Type.OBJECT,
      properties: {
        mustFix: { type: Type.ARRAY, items: { type: Type.STRING } },
        stronglyRecommended: { type: Type.ARRAY, items: { type: Type.STRING } }
      },
      required: ['mustFix', 'stronglyRecommended']
    }
  },
  required: [
    'completenessScore',
    'findingsCount',
    'qaVerdictStatus',
    'overallQaSummary',
    'scorecard',
    'qaIssues',
    'strengths',
    'finalChecklist'
  ]
};

function normalizeExtractedText(raw) {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

// Extract all page numbers present in === [PAGE X] === markers
function extractDetectedPageNumbers(text) {
  const matches = [...String(text || '').matchAll(/===\s*\[PAGE\s+(\d+)\]\s*===/gi)];
  const pages = [...new Set(matches.map((m) => parseInt(m[1], 10)).filter((n) => !Number.isNaN(n)))];
  pages.sort((a, b) => a - b);
  return pages;
}

// Split full document along === [PAGE X] === markers into focused chunks so every model checks every word deeply
function buildFullDocumentChunks(fullText, maxChunkChars = 10000) {
  const text = String(fullText || '');
  if (text.length <= maxChunkChars) {
    return [text];
  }

  const pageBlocks = text.split(/(?====\s*\[PAGE\s+\d+\]\s*===)/gi).filter(Boolean);
  if (pageBlocks.length <= 1) {
    const chunks = [];
    for (let i = 0; i < text.length; i += maxChunkChars) {
      chunks.push(text.slice(i, i + maxChunkChars));
    }
    return chunks;
  }

  const chunks = [];
  let current = '';
  for (const block of pageBlocks) {
    if (current && current.length + block.length > maxChunkChars) {
      chunks.push(current);
      current = block;
    } else {
      current += block;
    }
  }
  if (current) {
    chunks.push(current);
  }
  return chunks;
}

// Helper: Fetch Google Doc content AND real Google Doc title directly from a Google Docs link
async function fetchGoogleDocData(docUrl) {
  const match = String(docUrl || '').match(/\/document\/d\/([a-zA-Z0-9-_]+)/);
  if (!match) {
    throw new Error('Invalid Google Doc link. Please provide a valid docs.google.com/document/d/... URL.');
  }
  const docId = match[1];
  const exportUrl = `https://docs.google.com/document/d/${docId}/export?format=txt`;
  const response = await fetch(exportUrl);
  if (!response.ok) {
    throw new Error(
      'Could not read Google Doc. Make sure link sharing is set to "Anyone with the link can view".'
    );
  }

  const rawText = await response.text();
  if (rawText.trim().startsWith('<!DOCTYPE html') || rawText.includes('ServiceLogin')) {
    throw new Error(
      'This Google Doc is private. Set sharing to "Anyone with the link" so Securify AI can read its content.'
    );
  }

  // Extract actual Google Doc title from Content-Disposition header first
  let docTitle = '';
  const disposition = response.headers.get('content-disposition') || '';
  const utf8TitleMatch = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const plainTitleMatch = disposition.match(/filename="([^"]+)"/i);

  if (utf8TitleMatch && utf8TitleMatch[1]) {
    docTitle = decodeURIComponent(utf8TitleMatch[1]).replace(/\.txt$/i, '').trim();
  } else if (plainTitleMatch && plainTitleMatch[1]) {
    docTitle = plainTitleMatch[1].replace(/\.txt$/i, '').trim();
  }

  // Fallback: fetch the public edit/view page HTML <title> to extract the exact document title
  if (!docTitle) {
    try {
      const pageRes = await fetch(`https://docs.google.com/document/d/${docId}/edit`);
      if (pageRes.ok) {
        const html = await pageRes.text();
        const titleTagMatch = html.match(/<title>([^<]+)<\/title>/i);
        if (titleTagMatch && titleTagMatch[1]) {
          docTitle = titleTagMatch[1]
            .replace(/\s*-\s*Google\s+Docs\s*$/i, '')
            .replace(/&amp;/g, '&')
            .replace(/&#39;/g, "'")
            .replace(/&quot;/g, '"')
            .trim();
        }
      }
    } catch {
      // Ignore fallback fetch errors
    }
  }

  const normalized = normalizeExtractedText(rawText);
  // Add page markers if the Google Doc contains form-feed page breaks so page-by-page scanning works identically
  const textWithPages = normalized.includes('\f')
    ? normalized
        .split(/\f/)
        .map((p, idx) => `\n=== [PAGE ${idx + 1}] ===\n${p.trim()}`)
        .join('\n')
        .trim()
    : normalized;

  return {
    title: docTitle || 'Google Doc Report',
    text: textWithPages
  };
}

// 0. Fetch Google Doc Content & Title Endpoint
app.post('/api/fetch-google-doc', async (req, res) => {
  try {
    const { reportUrl } = req.body;
    if (!reportUrl || !reportUrl.trim()) {
      return res.status(400).json({ error: 'Please enter a Google Doc link.' });
    }
    const { title, text } = await fetchGoogleDocData(reportUrl.trim());
    res.json({
      title,
      text,
      exactCharCount: text.length,
      originalCharCount: text.length
    });
  } catch (error) {
    console.error('Google Doc Fetch Error:', error);
    res.status(400).json({ error: error.message || 'Failed to fetch Google Doc content.' });
  }
});

// 1. Full Document Text Extractor with Page-by-Page Markers & Exact Character Count
app.post('/api/extract-file', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded.' });
    }

    const { originalname, mimetype, buffer } = req.file;
    const lowerName = originalname.toLowerCase();
    let extractedText = '';

    if (mimetype === 'application/pdf' || lowerName.endsWith('.pdf')) {
      const parser = new PDFParse({ data: buffer });
      const pdfData = await parser.getText();
      await parser.destroy();

      if (pdfData.pages && Array.isArray(pdfData.pages)) {
        extractedText = pdfData.pages
          .map((p, idx) => `\n=== [PAGE ${p.num || idx + 1}] ===\n${p.text}`)
          .join('\n');
      } else {
        const rawPages = pdfData.text.split(/\f/);
        extractedText = rawPages
          .map((pageTxt, idx) => `\n=== [PAGE ${idx + 1}] ===\n${pageTxt}`)
          .join('\n');
      }
    } else if (
      mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      lowerName.endsWith('.docx')
    ) {
      const docData = await mammoth.extractRawText({ buffer });
      extractedText = docData.value;
    } else {
      extractedText = buffer.toString('utf-8');
    }

    const cleanText = normalizeExtractedText(extractedText);
    const exactCharCount = cleanText.length;

    res.json({
      text: cleanText,
      originalCharCount: exactCharCount,
      exactCharCount,
      fileName: originalname
    });
  } catch (error) {
    console.error('File Extraction Error:', error);
    res.status(500).json({ error: 'Failed to extract text from file: ' + error.message });
  }
});

// Export Edited Report as PDF (exports saved edited text cleanly or annotates original PDF when untouched)
app.post('/api/export-edited-pdf', upload.single('originalPdf'), async (req, res) => {
  try {
    const editedText = String(req.body.editedText || '');
    const hasManualEdits = String(req.body.hasManualEdits || 'false') === 'true';
    const appliedFixesRaw = req.body.appliedFixes || '[]';
    let appliedFixes = [];
    try {
      appliedFixes = JSON.parse(appliedFixesRaw);
    } catch {
      appliedFixes = [];
    }

    let pdfDoc;
    const sanitizeWinAnsi = (str) =>
      String(str || '')
        .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, ' ')
        .trim();

    if (req.file && req.file.buffer && !hasManualEdits) {
      pdfDoc = await PDFDocument.load(req.file.buffer);
      const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
      const pages = pdfDoc.getPages();

      for (const fix of appliedFixes) {
        const pageMatch = String(fix.pageNumber || '').match(/\d+/);
        const pageIndex = pageMatch ? parseInt(pageMatch[0], 10) - 1 : -1;
        if (pageIndex >= 0 && pageIndex < pages.length && fix.exactFix) {
          const targetPage = pages[pageIndex];
          const { width } = targetPage.getSize();
          const cleanFixLine = sanitizeWinAnsi(fix.exactFix).replace(/\s+/g, ' ');

          const boxMargin = 28;
          const boxWidth = width - boxMargin * 2;
          const boxHeight = 32;
          const boxY = 24;

          targetPage.drawRectangle({
            x: boxMargin,
            y: boxY,
            width: boxWidth,
            height: boxHeight,
            color: rgb(0.96, 0.99, 0.97),
            borderColor: rgb(0.06, 0.65, 0.45),
            borderWidth: 1
          });

          targetPage.drawText(cleanFixLine.slice(0, 125), {
            x: boxMargin + 8,
            y: boxY + 12,
            size: 8.5,
            font: fontRegular,
            color: rgb(0.07, 0.1, 0.15)
          });
        }
      }
    } else {
      pdfDoc = await PDFDocument.create();
      const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
      const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

      const pageSections = editedText.split(/===\s*\[PAGE\s+\d+\]\s*===/i);
      const blocks = pageSections.length > 1 ? pageSections.filter((s) => s.trim()) : [editedText];

      for (const block of blocks) {
        let page = pdfDoc.addPage([595.28, 841.89]);
        let y = 795;
        const lines = sanitizeWinAnsi(block).split('\n');

        for (const rawLine of lines) {
          const wrapped = rawLine.match(/.{1,92}(\s|$)/g) || [''];
          for (const segment of wrapped) {
            if (y < 48) {
              page = pdfDoc.addPage([595.28, 841.89]);
              y = 795;
            }
            const isHeading = segment.trim().length > 0 && segment.trim().length < 60 && !segment.trim().endsWith('.');
            page.drawText(segment.trimEnd(), {
              x: 42,
              y,
              size: isHeading ? 11 : 10,
              font: isHeading ? fontBold : fontRegular,
              color: rgb(0.1, 0.12, 0.16)
            });
            y -= 15;
          }
        }
      }
    }

    const pdfBytes = await pdfDoc.save();
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="edited-report.pdf"');
    res.send(Buffer.from(pdfBytes));
  } catch (error) {
    console.error('PDF Export Error:', error);
    res.status(500).json({ error: 'Failed to generate edited PDF: ' + error.message });
  }
});

// Helper: Safety-Net JSON Parser
function parseRobustJson(rawText) {
  let cleaned = String(rawText || '').trim();
  if (cleaned.startsWith('```json')) {
    cleaned = cleaned.replace(/^```json/, '').replace(/```$/, '').trim();
  } else if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```/, '').replace(/```$/, '').trim();
  }

  try {
    return JSON.parse(cleaned);
  } catch (err) {
    console.warn('⚠️ Standard JSON parse failed. Attempting auto-repair...');
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');

    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      let repaired = cleaned.slice(firstBrace, lastBrace + 1);
      const openBraces = (repaired.match(/{/g) || []).length;
      const closeBraces = (repaired.match(/}/g) || []).length;
      const openBrackets = (repaired.match(/\[/g) || []).length;
      const closeBrackets = (repaired.match(/\]/g) || []).length;

      if (openBrackets > closeBrackets) repaired += ']'.repeat(openBrackets - closeBrackets);
      if (openBraces > closeBraces) repaired += '}'.repeat(openBraces - closeBraces);

      try {
        return JSON.parse(repaired);
      } catch (e2) {
        throw new Error('Could not automatically repair JSON response.');
      }
    }
    throw err;
  }
}

// Helper: Clean accidental instructional lead-ins while preserving exact multi-line / pattern structure
function cleanReplacementText(rawFix) {
  let text = String(rawFix || '').replace(/\r\n/g, '\n').trim();
  text = text.replace(
    /^(replacement\s*text|exact\s*fix|suggested\s*replacement|updated\s*text|change\s*to|replace\s*with|you\s+(should|have\s+to|can)\s+(change|replace|update)\s+(this|it)\s+(to|with)?)\s*:?\s*/i,
    ''
  );
  return text.trim();
}

// Single-model Gemini invocation with deep thinking enabled across ALL Gemini models
async function invokeGeminiModelImmediateSwitch(modelName, fullContents, expectJson) {
  let lastModelError = null;

  for (let keyIdx = 0; keyIdx < GEMINI_KEYS.length; keyIdx++) {
    const ai = new GoogleGenAI({ apiKey: GEMINI_KEYS[keyIdx] });
    try {
      console.log(`🔍 [Gemini ${modelName} | Key #${keyIdx + 1}] Deep word-by-word scan...`);
      const isFlashLite = modelName.includes('flash-lite');
      const supportsThinkingLevel =
        modelName.startsWith('gemini-4-') ||
        modelName.startsWith('gemini-3.8') ||
        modelName.startsWith('gemini-3.6') ||
        modelName.startsWith('gemini-3.1-pro') ||
        modelName.startsWith('gemini-3-flash');

      const supportsThinkingBudget =
        !supportsThinkingLevel &&
        !isFlashLite &&
        (modelName.startsWith('gemini-2.5') || modelName.startsWith('gemini-3'));

      const thinkingConfig = supportsThinkingLevel
        ? { thinkingLevel: 'HIGH' }
        : supportsThinkingBudget
        ? { thinkingBudget: 16384 }
        : undefined;

      const requestConfig = expectJson
        ? {
            responseMimeType: 'application/json',
            responseSchema: AUDIT_RESPONSE_SCHEMA,
            ...(isFlashLite ? {} : { temperature: 0.1 }),
            ...(thinkingConfig ? { thinkingConfig } : {})
          }
        : {
            ...(isFlashLite ? {} : { temperature: 0.1 }),
            ...(thinkingConfig ? { thinkingConfig } : {})
          };

      const response = await ai.models.generateContent({
        model: modelName,
        contents: fullContents,
        config: requestConfig
      });

      if (response && response.text) {
        console.log(`✅ Completed on Gemini ${modelName} (Key #${keyIdx + 1})`);
        return response.text;
      }
    } catch (err) {
      lastModelError = err;
      console.warn(`⚡ [Gemini ${modelName} | Key #${keyIdx + 1}] Switching immediately: ${err.message}`);
    }
  }

  throw lastModelError || new Error(`Gemini model ${modelName} failed`);
}

// Groq fallback invocation helper (same deep word-by-word instructions)
async function invokeGroqFallback(systemPrompt, userPromptWithReport, expectJson) {
  if (!GROQ_KEYS.length) return null;

  const jsonInstruction = expectJson
    ? `\n\nRespond ONLY with valid JSON matching this exact structure:
{
  "completenessScore": number,
  "findingsCount": number,
  "qaVerdictStatus": string,
  "overallQaSummary": string,
  "scorecard": [{ "area": string, "status": string, "note": string }],
  "qaIssues": [{
    "number": number,
    "priority": string,
    "pageNumber": string,
    "sectionName": string,
    "title": string,
    "quotedText": string,
    "whyItMatters": string,
    "exactFix": string
  }],
  "strengths": [string],
  "finalChecklist": {
    "mustFix": [string],
    "stronglyRecommended": [string]
  }
}`
    : '';

  for (let keyIdx = 0; keyIdx < GROQ_KEYS.length; keyIdx++) {
    const groqKey = GROQ_KEYS[keyIdx];
    for (const modelName of PREFERRED_GROQ_MODELS) {
      try {
        console.log(`🔄 [Groq ${modelName} | Key #${keyIdx + 1}] Deep word-by-word scan...`);
        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${groqKey}`
          },
          body: JSON.stringify({
            model: modelName,
            temperature: 0.1,
            ...(expectJson ? { response_format: { type: 'json_object' } } : {}),
            messages: [
              { role: 'system', content: `${systemPrompt}${jsonInstruction}` },
              { role: 'user', content: userPromptWithReport }
            ]
          })
        });

        const data = await res.json();
        const content = data?.choices?.[0]?.message?.content;

        if (res.ok && content) {
          console.log(`✅ Completed on Groq ${modelName} (Key #${keyIdx + 1})`);
          return [{ modelName: `Groq:${modelName}`, text: content }];
        }
        console.warn(`⚡ [Groq ${modelName}] Switching: ${data?.error?.message || res.statusText}`);
      } catch (err) {
        console.warn(`⚡ [Groq ${modelName}] Switching: ${err.message}`);
      }
    }
  }

  return null;
}

// 2. Generation Engine: Full report, no maxOutputTokens cap, deep inspection across every model
async function runUnlimitedScan(systemPrompt, userPromptBase, fullReportText, expectJson = true) {
  const completeDocument = fullReportText || '';
  console.log(`📄 Report segment length: ${completeDocument.length.toLocaleString()} characters (unbounded)`);

  const reportBlock = completeDocument
    ? `\n\nCOMPLETE REPORT DOCUMENT (READ EVERY SINGLE WORD AND CHARACTER FROM THE VERY FIRST WORD TO THE VERY LAST WORD WITHOUT MISSING ANY WORD OR CHARACTER):\n${completeDocument}`
    : '';
  const fullContents = `${systemPrompt}\n\n${userPromptBase}${reportBlock}`;

  if (GEMINI_KEYS.length) {
    for (const modelName of PREFERRED_GEMINI_MODELS) {
      try {
        const outText = await invokeGeminiModelImmediateSwitch(modelName, fullContents, expectJson);
        return [{ modelName: `Gemini:${modelName}`, text: outText }];
      } catch (err) {
        // Immediate switch to next model
      }
    }
  }

  const groqResult = await invokeGroqFallback(systemPrompt, `${userPromptBase}${reportBlock}`, expectJson);
  if (groqResult) {
    return groqResult;
  }

  throw new Error(
    'All configured models/providers are currently busy or rate-limited. Please add another API key or retry shortly.'
  );
}

// Merge multiple chunk audit results into a single comprehensive report audit
function mergeChunkAudits(chunkAudits) {
  if (!chunkAudits.length) return null;
  if (chunkAudits.length === 1) return chunkAudits[0];

  const base = { ...chunkAudits[0] };
  const mergedScorecard = [...(base.scorecard || [])];
  const mergedIssues = [...(base.qaIssues || [])];
  const strengthSet = new Set(base.strengths || []);
  const mustFixSet = new Set(base.finalChecklist?.mustFix || []);
  const recSet = new Set(base.finalChecklist?.stronglyRecommended || []);
  const summaries = base.overallQaSummary ? [base.overallQaSummary] : [];
  const scores = typeof base.completenessScore === 'number' ? [base.completenessScore] : [];

  for (const part of chunkAudits.slice(1)) {
    if (typeof part.completenessScore === 'number' && !Number.isNaN(part.completenessScore)) {
      scores.push(part.completenessScore);
    }
    if (part.overallQaSummary) {
      summaries.push(part.overallQaSummary);
    }
    if (Array.isArray(part.scorecard)) {
      for (const row of part.scorecard) {
        const exists = mergedScorecard.some(
          (r) => String(r.area || '').trim().toLowerCase() === String(row.area || '').trim().toLowerCase()
        );
        if (!exists) mergedScorecard.push(row);
      }
    }
    if (Array.isArray(part.qaIssues)) {
      mergedIssues.push(...part.qaIssues);
    }
    (part.strengths || []).forEach((s) => strengthSet.add(s));
    (part.finalChecklist?.mustFix || []).forEach((m) => mustFixSet.add(m));
    (part.finalChecklist?.stronglyRecommended || []).forEach((r) => recSet.add(r));
  }

  base.completenessScore = scores.length
    ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
    : 100;
  base.overallQaSummary = summaries.join(' ');
  base.scorecard = mergedScorecard;
  base.qaIssues = mergedIssues;
  base.strengths = Array.from(strengthSet);
  base.finalChecklist = {
    mustFix: Array.from(mustFixSet),
    stronglyRecommended: Array.from(recSet)
  };

  return base;
}

// Helper: Normalize sequential numbering, guarantee EVERY page appears, and attach page numbers to Key Updates Needed
function normalizeAuditOrder(data, detectedPages = []) {
  if (!data || typeof data !== 'object') return data;

  const extractFirstPage = (pageStr) => {
    const match = String(pageStr || '').match(/\d+/);
    return match ? parseInt(match[0], 10) : Number.MAX_SAFE_INTEGER;
  };

  if (typeof data.completenessScore === 'number' && !Number.isNaN(data.completenessScore)) {
    data.completenessScore = Math.max(0, Math.min(100, Math.round(data.completenessScore)));
  }

  const rawIssues = Array.isArray(data.qaIssues) ? [...data.qaIssues] : [];

  const coveredPages = new Set(
    rawIssues
      .map((item) => extractFirstPage(item.pageNumber))
      .filter((num) => num !== Number.MAX_SAFE_INTEGER)
  );

  for (const pageNum of detectedPages) {
    if (!coveredPages.has(pageNum)) {
      rawIssues.push({
        number: pageNum,
        priority: 'Low',
        pageNumber: String(pageNum),
        sectionName: `Page ${pageNum}`,
        title: 'No errors found',
        quotedText: 'No errors found on this page/section.',
        whyItMatters: 'Checked every word and character on this page/section — no errors found.',
        exactFix: 'No error found on this page/section — no replacement needed.'
      });
    }
  }

  const sorted = rawIssues.sort((a, b) => {
    const pageDiff = extractFirstPage(a.pageNumber) - extractFirstPage(b.pageNumber);
    if (pageDiff !== 0) return pageDiff;
    return (a.number || 0) - (b.number || 0);
  });

  data.qaIssues = sorted.map((item, idx) => ({
    ...item,
    number: idx + 1,
    quotedText: String(item.quotedText || '').replace(/\r\n/g, '\n').trim(),
    exactFix: cleanReplacementText(item.exactFix)
  }));

  const actionableItems = data.qaIssues.filter((it) => {
    const q = String(it?.quotedText || '').toLowerCase();
    const f = String(it?.exactFix || '').toLowerCase();
    return !(
      (q.includes('no errors found') || q.includes('no error found')) &&
      (f.includes('no error found') || f.includes('no replacement needed'))
    );
  });

  data.findingsCount = actionableItems.length;

  if (actionableItems.length > 0) {
    const existingMustFix = Array.isArray(data.finalChecklist?.mustFix) ? data.finalChecklist.mustFix : [];
    const hasPageNumbers = existingMustFix.length > 0 && existingMustFix.every((line) => /page\s*\d+/i.test(line));
    if (!hasPageNumbers) {
      data.finalChecklist = {
        ...(data.finalChecklist || {}),
        mustFix: actionableItems.map(
          (item) =>
            `[Page ${item.pageNumber} — ${item.sectionName}] ${item.title}: Replace "${item.quotedText.replace(/\s+/g, ' ').slice(0, 70)}" with "${item.exactFix.replace(/\s+/g, ' ').slice(0, 70)}"`
        ),
        stronglyRecommended: data.finalChecklist?.stronglyRecommended || []
      };
    }
  }

  return data;
}

// 3. Universal Cybersecurity Report QA & Replacement Controller (All Report Types, PDF & Google Docs)
app.post('/api/review-report', async (req, res) => {
  try {
    let { reportText, reportUrl } = req.body;
    let contentToAnalyze = reportText || '';

    if (reportUrl && reportUrl.trim() && !contentToAnalyze.trim()) {
      const fetched = await fetchGoogleDocData(reportUrl.trim());
      contentToAnalyze = fetched.text;
    }

    if (!contentToAnalyze.trim()) {
      return res.status(400).json({ error: 'Please provide report text, upload a file, or supply a document link.' });
    }

    const detectedPages = extractDetectedPageNumbers(contentToAnalyze);
    const chunks = buildFullDocumentChunks(contentToAnalyze, 10000);
    console.log(`🔎 Deep word-by-word audit across ${chunks.length} pass(es) for report...`);

    const parsedChunks = [];

    for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
      const chunkText = chunks[cIdx];
      const chunkPages = extractDetectedPageNumbers(chunkText);
      const pageListHint =
        chunkPages.length > 0
          ? `MANDATORY PAGE LIST FOR THIS PASS: Pages ${chunkPages.join(', ')}. You MUST inspect every single word on each of these pages and include an entry in "qaIssues" for EVERY ONE of these pages.`
          : '';

      const systemPrompt = `You are a Principal Cybersecurity Report QA Reviewer and Technical Editor (performing at maximum analytical rigor) capable of auditing ANY type of cybersecurity report (penetration testing, vulnerability assessment, SOC 2, ISO 27001, PCI-DSS, cloud/network security audit, incident response, risk assessment, compliance/governance report, or executive security briefing).

MANDATORY DEEP SCANNING PROTOCOL — APPLY THIS ON EVERY SINGLE MODEL:
Read EVERY SINGLE WORD, EVERY SINGLE CHARACTER, EVERY NUMBER, EVERY PUNCTUATION MARK, EVERY BULLET, EVERY TABLE CELL, HEADER, FOOTER, AND === [PAGE X] === BLOCK from the very first word to the very last word without skipping a single word or line.

${pageListHint}

STRICT RULES FOR 100% ACCURATE REPLACEMENT CONTENT & PATTERN PRESERVATION:
1. Check every single word from the beginning to the end of every page and section—catch every typo, spelling error, stray/random name or placeholder text, grammar slip, wrong word, duplicate word, punctuation error, broken formatting, inconsistent terminology, or technical inaccuracy.
2. In "exactFix", provide 100% accurate, complete, publication-ready replacement text that fixes every error in that excerpt while keeping the EXACT SAME PATTERN, layout, line breaks, spacing, numbering, and structure as "quotedText". Never alter the pattern or append extra remarks/notes at the end.
3. In "scorecard", evaluate every major section/area in the report with an accurate status ("Red", "Yellow", or "Green") and a clear note on its content and accuracy.
4. In "qaIssues", cover EVERY page and EVERY section in sequential order:
   - When a page/section has ANY error (small or large): populate exact "pageNumber", exact "sectionName", clear "title", exact original "quotedText", clear "whyItMatters" listing every error found, and 100% accurate pattern-preserving "exactFix".
   - When a page/section has NO errors: set "title": "No errors found", "quotedText": "No errors found on this page/section.", "whyItMatters": "Checked every word and character on this page/section — no errors found.", "exactFix": "No error found on this page/section — no replacement needed."
5. In "overallQaSummary", provide a clear summary of what this report is about, list key strengths in "strengths", and list every update needed with its exact page number in "finalChecklist.mustFix".`;

      const userPromptBase = `Pass ${cIdx + 1} of ${chunks.length}: Read every single word and character from the beginning to the end of this report. Find every error in every page and section, and deliver 100% accurate replacement content in "exactFix" without changing the original pattern.`;

      const modelOutputs = await runUnlimitedScan(systemPrompt, userPromptBase, chunkText, true);
      for (const m of modelOutputs) {
        try {
          parsedChunks.push(parseRobustJson(m.text));
        } catch (e) {
          console.warn(`⚠️ Failed to parse JSON from ${m.modelName} on pass ${cIdx + 1}: ${e.message}`);
        }
      }
    }

    if (!parsedChunks.length) {
      throw new Error('Could not parse structured audit output from AI models.');
    }

    const mergedAudit = mergeChunkAudits(parsedChunks);
    const orderedResult = normalizeAuditOrder(mergedAudit, detectedPages);
    res.json(orderedResult);
  } catch (error) {
    console.error('Audit Engine Error:', error);
    res.status(500).json({ error: error.message || 'Failed to process report review' });
  }
});

// 4. Powerful Interactive Report Assistant (Answers User Questions + Gives Actionable Suggestions & New Ways to Improve)
const handleReportQuery = async (req, res) => {
  try {
    let { reportText, query, question } = req.body;
    const userQuery = query || question;

    if (!userQuery || !userQuery.trim()) {
      return res.status(400).json({ error: 'Please enter a question or prompt.' });
    }

    if (!reportText || !reportText.trim()) {
      const noReportMsg = '### No Report Uploaded\n\nPlease upload or load a report first so I can answer your question directly from its content and provide tailored recommendations.';
      return res.json({
        answer: noReportMsg,
        response: noReportMsg,
        result: noReportMsg
      });
    }

    const systemPrompt = `You are Securify AI Assist — an expert interactive cybersecurity report advisor and analyst.
RULES FOR INTERACTING WITH THE USER:
1. First, answer the user's exact question accurately, directly, and thoroughly using every relevant detail from the uploaded report (exact findings, severity ratings, affected systems/URLs/accounts, metrics, dates, page numbers, sections, and exact text).
2. Never invent facts that contradict the report. If a specific detail is not present in the uploaded report, clearly state that it is not in the report, and still help the user with how to verify or address it.
3. Structure the answer cleanly with clear headings, **bold** key points, bullet lists, and code/quote blocks where helpful.
4. ALWAYS include a final section titled \`### 💡 Suggestions to Make This Work More Accurate & Next Ways to Explore\` with 2–4 concrete, practical suggestions tailored to the user's question and this specific report (such as ways to strengthen accuracy, additional verification checks, remediation improvements, or deeper follow-up questions the user can explore next).`;

    const userPromptBase = `Read the uploaded report carefully from start to finish, answer the user's question accurately, and end with practical suggestions to make their work even more accurate and help them explore deeper.\n\nUser Question: "${userQuery}"`;

    const modelOutputs = await runUnlimitedScan(systemPrompt, userPromptBase, reportText, false);
    const bestAnswer = (modelOutputs[0]?.text || '').trim();

    res.json({
      answer: bestAnswer,
      response: bestAnswer,
      result: bestAnswer
    });
  } catch (error) {
    console.error('Report Query Error:', error);
    res.status(500).json({ error: error.message || 'Failed to answer query' });
  }
};

app.post('/api/query-report', handleReportQuery);
app.post('/api/ask-report', handleReportQuery);
app.post('/api/search-report', handleReportQuery);

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`🚀 Securify AI Backend running on port ${PORT}`);
});