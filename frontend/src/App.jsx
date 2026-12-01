import React, { useState, useEffect } from 'react';
import './App.css';
const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';

// Cleanly formats AI Assist responses with headings, bold text, lists, and code blocks
function FormattedAiResponse({ text }) {
  const [copiedBlock, setCopiedBlock] = useState(null);

  if (!text) return null;

  const copySnippet = (val, key) => {
    navigator.clipboard.writeText(val);
    setCopiedBlock(key);
    setTimeout(() => setCopiedBlock(null), 1800);
  };

  const segments = [];
  const fenceRegex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match;

  while ((match = fenceRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'text', content: text.slice(lastIndex, match.index) });
    }
    segments.push({ type: 'code', lang: match[1] || 'report-excerpt', content: match[2].trim() });
    lastIndex = fenceRegex.lastIndex;
  }
  if (lastIndex < text.length) {
    segments.push({ type: 'text', content: text.slice(lastIndex) });
  }

  const renderInline = (line) => {
    const tokens = line.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).filter(Boolean);
    return tokens.map((tok, i) => {
      if (tok.startsWith('**') && tok.endsWith('**')) {
        return (
          <strong key={i} style={{ color: '#f8fafc', fontWeight: '700' }}>
            {tok.slice(2, -2)}
          </strong>
        );
      }
      if (tok.startsWith('`') && tok.endsWith('`')) {
        return (
          <code
            key={i}
            style={{
              background: '#0f172a',
              color: '#a5b4fc',
              padding: '2px 7px',
              borderRadius: '6px',
              fontFamily: 'Consolas, Monaco, monospace',
              fontSize: '13.5px',
              border: '1px solid #334155',
            }}
          >
            {tok.slice(1, -1)}
          </code>
        );
      }
      return <React.Fragment key={i}>{tok}</React.Fragment>;
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      {segments.map((seg, sIdx) => {
        if (seg.type === 'code') {
          return (
            <div
              key={sIdx}
              style={{
                background: '#0b0f19',
                border: '1px solid #334155',
                borderRadius: '10px',
                overflow: 'hidden',
                margin: '6px 0',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '7px 14px',
                  background: '#111827',
                  borderBottom: '1px solid #334155',
                }}
              >
                <span style={{ fontSize: '11.5px', color: '#a5b4fc', fontWeight: '700', textTransform: 'uppercase' }}>
                  {seg.lang}
                </span>
                <button
                  type="button"
                  onClick={() => copySnippet(seg.content, `code-${sIdx}`)}
                  style={{
                    background: '#1e293b',
                    color: '#e2e8f0',
                    border: '1px solid #475569',
                    borderRadius: '6px',
                    padding: '4px 10px',
                    fontSize: '12px',
                    fontWeight: '600',
                    cursor: 'pointer',
                  }}
                >
                  {copiedBlock === `code-${sIdx}` ? '✓ Copied' : 'Copy'}
                </button>
              </div>
              <pre
                style={{
                  margin: 0,
                  padding: '14px',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  fontFamily: 'Consolas, Monaco, monospace',
                  fontSize: '13.5px',
                  lineHeight: '1.65',
                  color: '#6ee7b7',
                }}
              >
                {seg.content}
              </pre>
            </div>
          );
        }

        return seg.content.split('\n').map((rawLine, lIdx) => {
          const trimmed = rawLine.trim();
          if (!trimmed) {
            return <div key={`${sIdx}-${lIdx}`} style={{ height: '6px' }} />;
          }
          if (trimmed === '---' || trimmed === '***') {
            return <hr key={`${sIdx}-${lIdx}`} style={{ border: 'none', borderTop: '1px solid #334155', margin: '10px 0' }} />;
          }
          if (/^#{1,4}\s+/.test(trimmed)) {
            const heading = trimmed.replace(/^#{1,4}\s+/, '');
            return (
              <div
                key={`${sIdx}-${lIdx}`}
                style={{
                  color: '#c4b5fd',
                  fontSize: '16px',
                  fontWeight: '700',
                  marginTop: '10px',
                  marginBottom: '2px',
                }}
              >
                {renderInline(heading)}
              </div>
            );
          }
          if (/^[-*•]\s+/.test(trimmed)) {
            const bulletText = trimmed.replace(/^[-*•]\s+/, '');
            return (
              <div
                key={`${sIdx}-${lIdx}`}
                style={{
                  display: 'flex',
                  gap: '8px',
                  alignItems: 'flex-start',
                  paddingLeft: '8px',
                  color: '#e2e8f0',
                  fontSize: '14.5px',
                  lineHeight: '1.7',
                }}
              >
                <span style={{ color: '#818cf8', fontWeight: '700' }}>•</span>
                <div>{renderInline(bulletText)}</div>
              </div>
            );
          }
          return (
            <div key={`${sIdx}-${lIdx}`} style={{ color: '#e2e8f0', fontSize: '14.5px', lineHeight: '1.75' }}>
              {renderInline(trimmed)}
            </div>
          );
        });
      })}
    </div>
  );
}

function isNoErrorIssue(issue) {
  const q = String(issue?.quotedText || '').toLowerCase();
  const f = String(issue?.exactFix || '').toLowerCase();
  return (
    (q.includes('no errors found') || q.includes('no error found')) &&
    (f.includes('no error found') || f.includes('no replacement needed') || f.includes('no need to change'))
  );
}

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replaceQuotedInReport(sourceText, quotedText, replacementText, pageNumber) {
  const full = String(sourceText || '');
  const quote = String(quotedText || '').trim();
  const fix = String(replacementText || '');

  if (!quote) {
    return `${full}\n\n${fix}`;
  }

  // 1. Exact match
  if (full.includes(quote)) {
    return full.replace(quote, fix);
  }

  // 2. Whitespace/newline-flexible match
  const normalizedQuoteRegex = new RegExp(
    quote
      .split(/\s+/)
      .filter(Boolean)
      .map(escapeRegExp)
      .join('\\s+'),
    'm'
  );
  if (normalizedQuoteRegex.test(full)) {
    return full.replace(normalizedQuoteRegex, fix);
  }

  // 3. Target specific page block if present
  const pageMatch = String(pageNumber || '').match(/\d+/);
  if (pageMatch) {
    const pageNum = pageMatch[0];
    const pageMarkerRegex = new RegExp(`===\\s*\\[PAGE\\s+${pageNum}\\s*\\]\\s*===`, 'i');
    const nextPageRegex = new RegExp(`===\\s*\\[PAGE\\s+\\d+\\s*\\]\\s*===`, 'gi');
    const startMatch = pageMarkerRegex.exec(full);

    if (startMatch) {
      const blockStart = startMatch.index + startMatch[0].length;
      nextPageRegex.lastIndex = blockStart;
      const nextMatch = nextPageRegex.exec(full);
      const blockEnd = nextMatch ? nextMatch.index : full.length;
      const pageBlock = full.slice(blockStart, blockEnd);

      const firstLine = quote.split('\n').map((l) => l.trim()).find(Boolean) || quote;
      const firstLineRegex = new RegExp(
        firstLine
          .split(/\s+/)
          .filter(Boolean)
          .map(escapeRegExp)
          .join('\\s+'),
        'm'
      );

      if (firstLineRegex.test(pageBlock)) {
        const updatedBlock = pageBlock.replace(firstLineRegex, fix);
        return `${full.slice(0, blockStart)}${updatedBlock}${full.slice(blockEnd)}`;
      }

      return `${full.slice(0, blockEnd).trimEnd()}\n${fix}\n${full.slice(blockEnd).trimStart()}`;
    }
  }

  return `${full}\n\n${fix}`;
}

function renderHighlightedReportText(text, appliedFixesLog) {
  const full = String(text || '');
  const fixes = (appliedFixesLog || [])
    .map((item) => String(item?.exactFix || '').trim())
    .filter(Boolean);

  if (!fixes.length) {
    return full;
  }

  const combinedPattern = new RegExp(
    `(${fixes.map(escapeRegExp).join('|')})`,
    'g'
  );
  const parts = full.split(combinedPattern);

  return parts.map((part, i) => {
    if (fixes.includes(part)) {
      return (
        <mark
          key={i}
          style={{
            background: 'rgba(16, 185, 129, 0.25)',
            color: '#a7f3d0',
            border: '1px solid #10b981',
            borderRadius: '4px',
            padding: '1px 4px',
          }}
        >
          {part}
        </mark>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

function App() {
  const [activeTab, setActiveTab] = useState('device'); // 'text', 'device', 'url'
  const [reportText, setReportText] = useState('');
  const [savedReportText, setSavedReportText] = useState('');
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState(false);

  const [originalCharCount, setOriginalCharCount] = useState(0);
  const [reportUrl, setReportUrl] = useState('');
  const [fetchingDoc, setFetchingDoc] = useState(false);
  const [fileName, setFileName] = useState('');
  const [uploadedFileObj, setUploadedFileObj] = useState(null);
  const [filePreviewUrl, setFilePreviewUrl] = useState('');
  const [uploadedFileType, setUploadedFileType] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [auditResult, setAuditResult] = useState(null);
  const [copiedIdx, setCopiedIdx] = useState(null);
  const [justAppliedIdx, setJustAppliedIdx] = useState(null);

  // Custom edited replacement text map keyed by issue index
  const [editedFixes, setEditedFixes] = useState({});
  const [editingFixIdx, setEditingFixIdx] = useState(null);

  // Side report viewer & live edit/replace state
  const [showSideReport, setShowSideReport] = useState(false);
  const [isEditingReport, setIsEditingReport] = useState(false);
  const [sideViewMode, setSideViewMode] = useState('pdf'); // 'pdf' or 'editor'
  const [appliedFixesLog, setAppliedFixesLog] = useState([]);

  // Search Bar / Q&A States
  const [searchQuery, setSearchQuery] = useState('');
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchResult, setSearchResult] = useState(null);

  useEffect(() => {
    return () => {
      if (filePreviewUrl) URL.revokeObjectURL(filePreviewUrl);
    };
  }, [filePreviewUrl]);

  const getActiveFixText = (issue, idx) => {
    if (Object.prototype.hasOwnProperty.call(editedFixes, idx)) {
      return editedFixes[idx];
    }
    return issue?.exactFix || '';
  };

  const handleCopyFix = (text, idx) => {
    navigator.clipboard.writeText(text);
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx(null), 2000);
  };

  const handleSaveReportChanges = () => {
    setSavedReportText(reportText);
    setOriginalCharCount(reportText.length);
    setHasUnsavedChanges(false);
    setSaveFeedback(true);
    setTimeout(() => setSaveFeedback(false), 2500);
  };

  const handleApplyFixToReport = (issue, idx) => {
    if (!issue || isNoErrorIssue(issue)) return;
    const fixToApply = getActiveFixText(issue, idx);
    if (!fixToApply) return;

    const updated = replaceQuotedInReport(
      reportText,
      issue.quotedText,
      fixToApply,
      issue.pageNumber
    );

    setReportText(updated);
    setSavedReportText(updated);
    setHasUnsavedChanges(false);
    setOriginalCharCount(updated.length);
    setShowSideReport(true);
    setIsEditingReport(true);
    setSideViewMode('editor');
    setJustAppliedIdx(idx);
    setTimeout(() => {
      setJustAppliedIdx((prev) => (prev === idx ? null : prev));
    }, 2500);
    setAppliedFixesLog((prev) => [
      ...prev.filter((item) => item.idx !== idx),
      {
        idx,
        pageNumber: issue.pageNumber || '1',
        sectionName: issue.sectionName || 'Section',
        title: issue.title || `Fix #${idx + 1}`,
        quotedText: issue.quotedText || '',
        exactFix: fixToApply,
      },
    ]);
  };

  const handleDownloadEditedPdf = async () => {
    setExportingPdf(true);
    try {
      const textToExport = reportText;
      setSavedReportText(textToExport);
      setHasUnsavedChanges(false);

      const formData = new FormData();
      const isOriginalPdf =
        uploadedFileObj && (uploadedFileType === 'application/pdf' || fileName.toLowerCase().endsWith('.pdf'));

      if (isOriginalPdf) {
        formData.append('originalPdf', uploadedFileObj);
      }
      formData.append('editedText', textToExport);
      formData.append('hasManualEdits', String(isEditingReport || appliedFixesLog.length > 0 || textToExport !== savedReportText));
      formData.append('appliedFixes', JSON.stringify(appliedFixesLog));

      const res = await fetch(`${API_URL}/api/export-edited-pdf`, {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to download edited PDF.');
      }

      const blob = await res.blob();
      const baseName = (fileName || 'cybersecurity-report').replace(/\.[^/.]+$/, '');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${baseName}-edited.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error(err);
      alert(err.message || 'Error exporting edited PDF.');
    } finally {
      setExportingPdf(false);
    }
  };

  const handleLoadGoogleDoc = async () => {
    if (!reportUrl.trim()) {
      alert('Please paste a Google Doc link first.');
      return;
    }
    setFetchingDoc(true);
    try {
      const res = await fetch(`${API_URL}/api/fetch-google-doc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportUrl: reportUrl.trim() }),
      });
      const data = await res.json();
      if (res.ok) {
        const docText = data.text || '';
        const docTitle = data.title || 'Google Doc Report';
        setReportText(docText);
        setSavedReportText(docText);
        setHasUnsavedChanges(false);
        setOriginalCharCount(data.exactCharCount || docText.length);
        setFileName(docTitle);
        setUploadedFileObj(null);
        setFilePreviewUrl('');
        setUploadedFileType('google-doc');
        setAppliedFixesLog([]);
        setSideViewMode('editor');
        setShowSideReport(true);
      } else {
        alert(data.error || 'Failed to load Google Doc content.');
      }
    } catch (err) {
      console.error(err);
      alert('Error connecting to backend Google Doc loader.');
    } finally {
      setFetchingDoc(false);
    }
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    if (filePreviewUrl) URL.revokeObjectURL(filePreviewUrl);
    const objectUrl = URL.createObjectURL(file);

    setFileName(file.name);
    setUploadedFileObj(file);
    setFilePreviewUrl(objectUrl);
    setUploadedFileType(file.type || file.name.split('.').pop().toLowerCase());
    setAppliedFixesLog([]);
    setEditedFixes({});
    setEditingFixIdx(null);
    setSideViewMode('pdf');
    setIsEditingReport(false);
    setHasUnsavedChanges(false);

    const formData = new FormData();
    formData.append('file', file);

    setExtracting(true);
    try {
      const res = await fetch(`${API_URL}/api/extract-file`, {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (res.ok) {
        const extracted = data.text || '';
        setReportText(extracted);
        setSavedReportText(extracted);
        setOriginalCharCount(
          typeof data.exactCharCount === 'number'
            ? data.exactCharCount
            : typeof data.originalCharCount === 'number'
            ? data.originalCharCount
            : extracted.length
        );
      } else {
        alert(data.error || 'Failed to extract text.');
      }
    } catch (err) {
      console.error(err);
      alert('Error connecting to backend extraction API.');
    } finally {
      setExtracting(false);
    }
  };

  const handleRunAudit = async () => {
    if (!reportText.trim() && !reportUrl.trim()) {
      alert('Please provide report text, upload a file, or enter a document URL first.');
      return;
    }

    setLoading(true);
    setAuditResult(null);
    setSearchResult(null);
    setEditedFixes({});
    setEditingFixIdx(null);

    try {
      let currentText = reportText;
      if (activeTab === 'url' && reportUrl.trim() && !currentText.trim()) {
       const docRes = await fetch(`${API_URL}/api/fetch-google-doc`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reportUrl: reportUrl.trim() }),
        });
        const docData = await docRes.json();
        if (docRes.ok && docData.text) {
          currentText = docData.text;
          setReportText(docData.text);
          setSavedReportText(docData.text);
          setOriginalCharCount(docData.text.length);
          setFileName(docData.title || 'Google Doc Report');
        } else {
          alert(docData.error || 'Failed to fetch Google Doc content.');
          setLoading(false);
          return;
        }
      }

    const res = await fetch(`${API_URL}/api/review-report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportText: currentText, reportUrl }),
      });
      const data = await res.json();
      if (res.ok) {
        setAuditResult(data);
      } else {
        alert(data.error || 'Audit review failed.');
      }
    } catch (err) {
      console.error(err);
      alert('Error connecting to backend review API.');
    } finally {
      setLoading(false);
    }
  };

  const handleSearchSubmit = async (e) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;

    setSearchLoading(true);
    setSearchResult(null);

    try {
      const res = await fetch(`${API_URL}/api/query-report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportText: reportText || '',
          query: searchQuery,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setSearchResult(data.answer || data.response || data.result);
      } else {
        alert(data.error || 'Search query failed.');
      }
    } catch (err) {
      console.error(err);
      alert('Error connecting to backend search API.');
    } finally {
      setSearchLoading(false);
    }
  };

  const handleToggleSideReport = () => {
    if (!reportText && !reportUrl && !filePreviewUrl) {
      alert('No report loaded yet.');
      return;
    }
    setShowSideReport((prev) => !prev);
  };

  const canViewReport = Boolean(reportText.trim() || reportUrl.trim() || filePreviewUrl);
  const isPdfPreview =
    activeTab === 'device' &&
    filePreviewUrl &&
    (uploadedFileType === 'application/pdf' || fileName.toLowerCase().endsWith('.pdf'));

  const actionableIssues = (auditResult?.qaIssues || []).filter((issue) => !isNoErrorIssue(issue));
  const replacedItemsOnly = actionableIssues;

  const allReplacementsOnlyText = replacedItemsOnly
    .map((issue, idx) => getActiveFixText(issue, auditResult.qaIssues.indexOf(issue)) || `${idx + 1}. ${issue.exactFix}`)
    .join('\n\n----------------------------------------\n\n');

  return (
    <div style={{ minHeight: '100vh', background: '#0b0f19', color: '#f3f4f6', fontFamily: 'Inter, sans-serif', padding: '40px 24px' }}>
      <div style={{ maxWidth: showSideReport ? '100%' : '1200px', margin: '0 auto', transition: 'max-width 0.25s ease' }}>

        {/* Header */}
        <div style={{ marginBottom: '36px' }}>
          <h1 style={{ fontSize: '28px', fontWeight: 'bold', color: '#c4b5fd', margin: '0 0 6px 0', letterSpacing: '-0.5px' }}>Securify AI</h1>
          <p style={{ color: '#ddd6fe', fontSize: '15px', margin: 0, fontWeight: '500' }}>Cybersecurity Report Reviewer</p>
        </div>

        {/* Main Workspace Container */}
        <div
          style={{
            display: showSideReport ? 'grid' : 'block',
            gridTemplateColumns: showSideReport ? 'minmax(0, 1fr) minmax(0, 1fr)' : '1fr',
            gap: '24px',
            alignItems: 'start',
          }}
        >
          {/* Left Column: Upload & Audit Results */}
          <div style={{ minWidth: 0 }}>
            {/* Upload Card */}
            <div style={{ background: '#111827', border: '1px solid #1f2937', borderRadius: '16px', padding: '28px', marginBottom: '36px', boxShadow: '0 10px 30px rgba(0,0,0,0.3)' }}>

              {/* Tabs Row */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px', flexWrap: 'wrap', gap: '12px' }}>
                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    aria-disabled="true"
                    onClick={(e) => {
                      e.preventDefault();
                    }}
                    style={{ padding: '9px 18px', background: '#1f2937', color: '#9ca3af', border: '1px solid #374151', borderRadius: '8px', cursor: 'not-allowed', fontWeight: '600', fontSize: '14px', opacity: 0.7 }}
                  >
                    🔒 Paste Text
                  </button>
                  <button
                    onClick={() => setActiveTab('device')}
                    style={{ padding: '9px 18px', background: activeTab === 'device' ? '#6366f1' : '#1f2937', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: '600', fontSize: '14px' }}
                  >
                    Upload from Device
                  </button>
                  <button
                    onClick={() => setActiveTab('url')}
                    style={{ padding: '9px 18px', background: activeTab === 'url' ? '#6366f1' : '#1f2937', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: '600', fontSize: '14px' }}
                  >
                    Google Doc Link
                  </button>
                </div>
              </div>

              {/* Tab Content */}
              {activeTab === 'text' && (
                <textarea
                  rows="6"
                  value={reportText}
                  onChange={(e) => {
                    setReportText(e.target.value);
                    setOriginalCharCount(e.target.value.length);
                    setHasUnsavedChanges(true);
                  }}
                  placeholder="Paste any cybersecurity report text here..."
                  style={{ width: '100%', padding: '14px', background: '#1f2937', border: '1px solid #374151', color: '#fff', borderRadius: '10px', boxSizing: 'border-box', fontSize: '15px' }}
                />
              )}

              {activeTab === 'device' && (
                <div style={{ border: '2px dashed #374151', borderRadius: '10px', padding: '40px', textAlign: 'center', background: '#161e2e' }}>
                  <input type="file" id="fileUpload" onChange={handleFileUpload} style={{ display: 'none' }} accept="*" />
                  <label htmlFor="fileUpload" style={{ cursor: 'pointer', display: 'block' }}>
                    {fileName ? (
                      <div>
                        <div style={{ color: '#10b981', fontWeight: '600', fontSize: '16px' }}>Loaded file: {fileName}</div>
                        {extracting ? (
                          <div style={{ color: '#9ca3af', fontSize: '13px', marginTop: '8px' }}>Counting exact characters and reading report...</div>
                        ) : (
                          reportText && (
                            <div style={{ color: '#c4b5fd', fontSize: '14px', fontWeight: '600', marginTop: '8px' }}>
                              ✅ Exact characters in report: {originalCharCount.toLocaleString()}
                            </div>
                          )
                        )}
                      </div>
                    ) : (
                      <span style={{ color: '#9ca3af', display: 'inline-flex', alignItems: 'center', gap: '10px', fontSize: '16px' }}>
                        <span style={{ background: '#374151', color: '#fff', width: '28px', height: '28px', borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold' }}>+</span>
                        Add your file
                      </span>
                    )}
                  </label>
                </div>
              )}

              {activeTab === 'url' && (
                <div>
                  <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      value={reportUrl}
                      onChange={(e) => setReportUrl(e.target.value)}
                      placeholder="https://docs.google.com/document/d/..."
                      style={{ flex: 1, minWidth: '240px', padding: '14px', background: '#1f2937', border: '1px solid #374151', color: '#fff', borderRadius: '10px', boxSizing: 'border-box', fontSize: '15px' }}
                    />
                    <button
                      type="button"
                      onClick={handleLoadGoogleDoc}
                      disabled={fetchingDoc}
                      style={{ padding: '14px 20px', background: '#4f46e5', color: '#fff', border: 'none', borderRadius: '10px', fontWeight: '600', fontSize: '14px', cursor: 'pointer' }}
                    >
                      {fetchingDoc ? 'Loading Doc...' : 'Load Google Doc Content'}
                    </button>
                  </div>
                  {reportText && activeTab === 'url' && (
                    <div style={{ marginTop: '14px' }}>
                      <div style={{ color: '#10b981', fontSize: '13.5px', fontWeight: '600', marginBottom: '8px' }}>
                        ✅ {fileName} Loaded — Exact characters: {originalCharCount.toLocaleString()}
                      </div>
                      <textarea
                        rows="6"
                        value={reportText}
                        onChange={(e) => {
                          setReportText(e.target.value);
                          setOriginalCharCount(e.target.value.length);
                          setHasUnsavedChanges(true);
                        }}
                        style={{ width: '100%', padding: '14px', background: '#161e2e', border: '1px solid #374151', color: '#f8fafc', borderRadius: '10px', boxSizing: 'border-box', fontSize: '14px', lineHeight: '1.7' }}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Run the report Button */}
              <div style={{ marginTop: '24px', display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  onClick={handleRunAudit}
                  disabled={loading || extracting || fetchingDoc}
                  style={{ padding: '14px 32px', background: '#10b981', color: '#fff', border: 'none', borderRadius: '10px', fontWeight: '600', fontSize: '16px', cursor: 'pointer', boxShadow: '0 4px 12px rgba(16, 185, 129, 0.3)' }}
                >
                  {loading ? 'Reading Full Report...' : 'Run the report'}
                </button>
              </div>
            </div>

            {/* Audit Results Dashboard */}
            {auditResult && (
              <div>
                {/* Top Metrics Row */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '24px', marginBottom: '36px' }}>
                  <div style={{ background: '#111827', border: '1px solid #1f2937', borderRadius: '16px', padding: '24px' }}>
                    <div style={{ color: '#9ca3af', fontSize: '13px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Completeness Score</div>
                    <div style={{ fontSize: '36px', fontWeight: 'bold', color: '#a78bfa', marginTop: '10px' }}>
                      {auditResult.completenessScore} <span style={{ fontSize: '18px', color: '#c4b5fd' }}>/ 100</span>
                    </div>
                  </div>
                  <div style={{ background: '#111827', border: '1px solid #1f2937', borderRadius: '16px', padding: '24px' }}>
                    <div style={{ color: '#9ca3af', fontSize: '13px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Report Findings</div>
                    <div style={{ fontSize: '36px', fontWeight: 'bold', color: '#fff', marginTop: '10px' }}>
                      {auditResult.findingsCount ?? 0}
                    </div>
                  </div>
                  <div style={{ background: '#111827', border: '1px solid #1f2937', borderRadius: '16px', padding: '24px' }}>
                    <div style={{ color: '#9ca3af', fontSize: '13px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Section Fixes Ready</div>
                    <div style={{ fontSize: '36px', fontWeight: 'bold', color: '#ef4444', marginTop: '10px' }}>
                      {actionableIssues.length}
                    </div>
                  </div>
                </div>

                {/* Verdict Box */}
                <div style={{ background: '#111827', border: '1px solid #1f2937', borderRadius: '16px', padding: '28px', marginBottom: '36px' }}>
                  <h2 style={{ fontSize: '20px', color: '#fff', marginTop: 0, marginBottom: '10px' }}>Overall QA Verdict: {auditResult.qaVerdictStatus}</h2>
                  <p style={{ color: '#d1d5db', lineHeight: '1.75', margin: 0, fontSize: '15px' }}>{auditResult.overallQaSummary}</p>
                </div>

                {/* Section-by-Section QA Scorecard */}
                {auditResult.scorecard && auditResult.scorecard.length > 0 && (
                  <div style={{ background: '#111827', border: '1px solid #1f2937', borderRadius: '16px', padding: '28px', marginBottom: '36px' }}>
                    <h3 style={{ fontSize: '20px', color: '#818cf8', marginTop: 0, marginBottom: '20px', fontWeight: 'bold' }}>Section-by-Section QA Status Scorecard</h3>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                      {auditResult.scorecard.map((row, idx) => (
                        <div key={idx} style={{ padding: '16px 20px', background: '#161e2e', borderRadius: '10px', borderLeft: `5px solid ${row.status === 'Red' ? '#ef4444' : row.status === 'Yellow' ? '#f59e0b' : '#10b981'}` }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '10px', flexWrap: 'wrap' }}>
                            <div style={{ color: '#ffffff', fontWeight: '700', fontSize: '16px' }}>
                              {row.status === 'Red' ? '🔴' : row.status === 'Yellow' ? '🟡' : '🟢'} {row.area}
                            </div>
                            <span style={{ fontSize: '12px', fontWeight: '700', color: row.status === 'Red' ? '#fca5a5' : row.status === 'Yellow' ? '#fcd34d' : '#6ee7b7' }}>
                              {row.status}
                            </span>
                          </div>
                          <div style={{ color: '#d1d5db', fontSize: '14.5px', lineHeight: '1.7' }}>
                            {row.note}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Every Page & Section Review + Editable Replacement Text */}
                <h3 style={{ fontSize: '22px', color: '#fff', marginBottom: '24px', fontWeight: 'bold' }}>
                  Every Page &amp; Section Review — Mistakes &amp; Replacement Text ({auditResult.qaIssues?.length || 0} Pages/Sections)
                </h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '30px', marginBottom: '40px' }}>
                  {auditResult.qaIssues?.map((issue, idx) => {
                    const cleanSection = isNoErrorIssue(issue);
                    const activeFix = getActiveFixText(issue, idx);
                    const isEditingThisFix = editingFixIdx === idx;
                    const isApplied = justAppliedIdx === idx;

                    return (
                      <div
                        key={idx}
                        style={{
                          background: '#111827',
                          border: cleanSection ? '1px solid #1e3a34' : '1px solid #374151',
                          borderRadius: '16px',
                          padding: '30px',
                          boxShadow: '0 8px 24px rgba(0,0,0,0.4)'
                        }}
                      >
                        {/* Issue Title & Priority */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
                          <h4 style={{ margin: 0, color: '#fff', fontSize: '18px', fontWeight: 'bold' }}>
                            {cleanSection ? '🟢' : '🔴'} {issue.number || idx + 1}. {issue.title}
                          </h4>
                          <span
                            style={{
                              background: cleanSection ? '#064e3b' : '#7f1d1d',
                              color: cleanSection ? '#6ee7b7' : '#fca5a5',
                              padding: '6px 12px',
                              borderRadius: '8px',
                              fontSize: '13px',
                              fontWeight: '600'
                            }}
                          >
                            {cleanSection ? 'No Error Found' : (issue.priority || 'Must Fix')}
                          </span>
                        </div>

                        {/* Exact Page No & Section Location */}
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '12px', marginBottom: '20px', background: '#161e2e', padding: '16px', borderRadius: '10px', border: '1px solid #2d3748' }}>
                          <div>
                            <span style={{ color: '#9ca3af', fontSize: '11.5px', textTransform: 'uppercase', fontWeight: '700', letterSpacing: '0.5px', display: 'block', marginBottom: '4px' }}>
                              Exact Page Number:
                            </span>
                            <span style={{ color: '#c4b5fd', fontSize: '15px', fontWeight: '700' }}>
                              📄 {issue.pageNumber || 'Verify Page'}
                            </span>
                          </div>
                          <div>
                            <span style={{ color: '#9ca3af', fontSize: '11.5px', textTransform: 'uppercase', fontWeight: '700', letterSpacing: '0.5px', display: 'block', marginBottom: '4px' }}>
                              Section / Heading:
                            </span>
                            <span style={{ color: '#93c5fd', fontSize: '15px', fontWeight: '700' }}>
                              📑 {issue.sectionName || issue.sectionRef}
                            </span>
                          </div>
                        </div>

                        {/* Original Text / Status */}
                        <div
                          style={{
                            background: cleanSection ? '#0f241e' : '#1f1315',
                            border: cleanSection ? '1px solid #10b981' : '1px solid #7f1d1d',
                            padding: '20px',
                            borderRadius: '12px',
                            color: cleanSection ? '#a7f3d0' : '#fecaca',
                            marginBottom: '16px'
                          }}
                        >
                          <div
                            style={{
                              fontSize: '12px',
                              letterSpacing: '0.5px',
                              color: cleanSection ? '#6ee7b7' : '#f87171',
                              fontWeight: '800',
                              textTransform: 'uppercase',
                              marginBottom: '8px'
                            }}
                          >
                            {cleanSection ? 'Replace Text or Content:' : 'Original Text to Replace:'}
                          </div>
                          <div
                            style={{
                              whiteSpace: 'pre-wrap',
                              lineHeight: '1.8',
                              fontSize: '14.5px',
                              color: cleanSection ? '#ecfdf5' : '#fee2e2',
                              fontFamily: 'system-ui, sans-serif',
                              background: cleanSection ? '#091713' : '#150a0c',
                              padding: '16px',
                              borderRadius: '8px',
                              border: cleanSection ? '1px solid #065f46' : '1px solid #55161c'
                            }}
                          >
                            {cleanSection
                              ? 'No errors found on this page/section.'
                              : issue.quotedText}
                          </div>
                        </div>

                        {/* Errors */}
                        <div style={{ background: '#161e2e', padding: '18px', borderRadius: '12px', marginBottom: '20px', border: '1px solid #2d3748' }}>
                          <div style={{ fontSize: '12px', letterSpacing: '0.5px', color: cleanSection ? '#6ee7b7' : '#fca5a5', fontWeight: '800', textTransform: 'uppercase', marginBottom: '6px' }}>
                            Errors:
                          </div>
                          <p style={{ color: '#d1d5db', fontSize: '15px', lineHeight: '1.7', margin: 0 }}>
                            {cleanSection
                              ? 'Checked every word and character on this page/section — no errors found.'
                              : issue.whyItMatters}
                          </p>
                        </div>

                        {/* Replacement Text / Fix with Inline Edit, Apply & Copy */}
                        <div style={{ background: '#a7f3d0', border: '2px solid #059669', padding: '22px', borderRadius: '12px', color: '#022c22', boxShadow: '0 4px 15px rgba(5, 150, 105, 0.2)' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
                            <div style={{ fontSize: '12px', letterSpacing: '0.5px', color: '#064e3b', fontWeight: '800', textTransform: 'uppercase' }}>
                              Replacement Text / Fix ({issue.pageNumber} — {issue.sectionName || issue.sectionRef}):
                            </div>
                            <div style={{ display: 'flex', gap: '10px', marginLeft: 'auto', flexWrap: 'wrap' }}>
                              {!cleanSection && (
                                <button
                                  type="button"
                                  onClick={() => setEditingFixIdx(isEditingThisFix ? null : idx)}
                                  style={{
                                    background: isEditingThisFix ? '#0f766e' : '#065f46',
                                    color: '#ffffff',
                                    border: 'none',
                                    padding: '8px 14px',
                                    borderRadius: '8px',
                                    fontSize: '13px',
                                    fontWeight: '700',
                                    cursor: 'pointer',
                                  }}
                                >
                                  {isEditingThisFix ? '✓ Done Editing' : '✏️ Edit Replacement'}
                                </button>
                              )}
                              {!cleanSection && (
                                <button
                                  type="button"
                                  onClick={() => handleApplyFixToReport(issue, idx)}
                                  style={{
                                    background: isApplied ? '#047857' : '#1d4ed8',
                                    color: '#ffffff',
                                    border: 'none',
                                    padding: '8px 16px',
                                    borderRadius: '8px',
                                    fontSize: '13px',
                                    fontWeight: '700',
                                    cursor: 'pointer',
                                  }}
                                >
                                  {isApplied ? '✓ Applied to Report' : '↗ Apply to Report'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleCopyFix(activeFix, idx)}
                                style={{
                                  background: copiedIdx === idx ? '#047857' : '#065f46',
                                  color: '#ffffff',
                                  border: 'none',
                                  padding: '8px 18px',
                                  borderRadius: '8px',
                                  fontSize: '13px',
                                  fontWeight: '700',
                                  cursor: 'pointer',
                                  boxShadow: '0 2px 5px rgba(0,0,0,0.15)',
                                  transition: 'background 0.2s'
                                }}
                              >
                                {copiedIdx === idx ? '✓ Copied Successfully!' : '📋 Copy Replacement Text'}
                              </button>
                            </div>
                          </div>

                          {isEditingThisFix && !cleanSection ? (
                            <textarea
                              rows="5"
                              value={activeFix}
                              onChange={(e) =>
                                setEditedFixes((prev) => ({ ...prev, [idx]: e.target.value }))
                              }
                              style={{
                                width: '100%',
                                padding: '16px',
                                borderRadius: '8px',
                                border: '2px solid #047857',
                                background: '#ffffff',
                                color: '#022c22',
                                fontFamily: 'system-ui, sans-serif',
                                fontSize: '15px',
                                fontWeight: '600',
                                lineHeight: '1.8',
                                boxSizing: 'border-box',
                              }}
                            />
                          ) : (
                            <div style={{ whiteSpace: 'pre-wrap', lineHeight: '1.8', fontSize: '15px', fontWeight: '600', color: '#022c22', background: '#ecfdf5', padding: '18px', borderRadius: '8px', border: '1px solid #6ee7b7' }}>
                              {activeFix}
                            </div>
                          )}
                        </div>

                      </div>
                    );
                  })}
                </div>

                {/* SUMMARY OF THE REPORT */}
                <div style={{ background: '#111827', border: '1px solid #2d3748', borderRadius: '16px', padding: '28px', marginBottom: '36px', boxShadow: '0 10px 25px rgba(0,0,0,0.4)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
                    <h3 style={{ color: '#c4b5fd', margin: 0, fontSize: '20px', fontWeight: 'bold' }}>
                      📘 Summary of the Report
                    </h3>
                    <span style={{ background: '#1e1b4b', color: '#ddd6fe', border: '1px solid #4f46e5', padding: '6px 14px', borderRadius: '8px', fontSize: '13px', fontWeight: '700' }}>
                      Completeness: {auditResult.completenessScore} / 100 · {auditResult.findingsCount ?? 0} Findings
                    </span>
                  </div>

                  <p style={{ color: '#e2e8f0', fontSize: '15px', lineHeight: '1.8', marginTop: 0, marginBottom: '18px', background: '#161e2e', padding: '16px 18px', borderRadius: '10px', border: '1px solid #2d3748' }}>
                    {auditResult.overallQaSummary}
                  </p>

                  {auditResult.strengths && auditResult.strengths.length > 0 && (
                    <div style={{ background: '#161e2e', border: '1px solid #2d3748', borderRadius: '12px', padding: '18px', marginBottom: '16px' }}>
                      <div style={{ color: '#93c5fd', fontSize: '12px', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '10px' }}>
                        What This Report Covers &amp; Key Strengths
                      </div>
                      <ul style={{ margin: 0, paddingLeft: '20px', color: '#e2e8f0', fontSize: '14.5px', lineHeight: '1.8' }}>
                        {auditResult.strengths.map((item, i) => (
                          <li key={i} style={{ marginBottom: '4px' }}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {auditResult.finalChecklist?.mustFix && auditResult.finalChecklist.mustFix.length > 0 && (
                    <div style={{ background: '#161e2e', border: '1px solid #2d3748', borderRadius: '12px', padding: '18px' }}>
                      <div style={{ color: '#c4b5fd', fontSize: '12px', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '10px' }}>
                        Key Updates Needed (With Page Numbers)
                      </div>
                      <ul style={{ margin: 0, paddingLeft: '20px', color: '#e2e8f0', fontSize: '14.5px', lineHeight: '1.8' }}>
                        {auditResult.finalChecklist.mustFix.map((item, i) => (
                          <li key={i} style={{ marginBottom: '4px' }}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                {/* ALL REPLACEMENTS DONE IN THIS REPORT (Only Replaced Content) */}
                <div style={{ background: '#111827', border: '1px solid #2d3748', borderRadius: '16px', padding: '28px', marginBottom: '36px', boxShadow: '0 10px 25px rgba(0,0,0,0.4)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
                    <h3 style={{ color: '#93c5fd', margin: 0, fontSize: '20px', fontWeight: 'bold' }}>
                      All Replacements Done in This Report ({replacedItemsOnly.length})
                    </h3>

                    {replacedItemsOnly.length > 0 && (
                      <button
                        type="button"
                        onClick={() => handleCopyFix(allReplacementsOnlyText, 'all-replacements-log')}
                        style={{
                          background: copiedIdx === 'all-replacements-log' ? '#047857' : '#312e81',
                          color: '#f8fafc',
                          border: '1px solid #6366f1',
                          padding: '8px 18px',
                          borderRadius: '8px',
                          fontSize: '13px',
                          fontWeight: '700',
                          cursor: 'pointer',
                        }}
                      >
                        {copiedIdx === 'all-replacements-log' ? '✓ Copied All Replacements!' : '📋 Copy All Replacements'}
                      </button>
                    )}
                  </div>

                  {replacedItemsOnly.length === 0 ? (
                    <div style={{ background: '#161e2e', border: '1px solid #10b981', padding: '18px', borderRadius: '12px', color: '#6ee7b7', fontWeight: '600', fontSize: '15px' }}>
                      No content replacements needed in this report.
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
                      {replacedItemsOnly.map((issue) => {
                        const realIdx = auditResult.qaIssues.indexOf(issue);
                        const fixVal = getActiveFixText(issue, realIdx);
                        return (
                          <div
                            key={realIdx}
                            style={{
                              background: '#161e2e',
                              border: '1px solid #334155',
                              borderLeft: '4px solid #10b981',
                              padding: '18px 20px',
                              borderRadius: '12px',
                              color: '#f1f5f9',
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '10px' }}>
                              <button
                                type="button"
                                onClick={() => handleCopyFix(fixVal, `only-rep-${realIdx}`)}
                                style={{
                                  background: copiedIdx === `only-rep-${realIdx}` ? '#059669' : '#1f2937',
                                  color: '#6ee7b7',
                                  border: '1px solid #10b981',
                                  padding: '6px 14px',
                                  borderRadius: '7px',
                                  fontSize: '12.5px',
                                  fontWeight: '700',
                                  cursor: 'pointer',
                                }}
                              >
                                {copiedIdx === `only-rep-${realIdx}` ? '✓ Copied!' : '📋 Copy Replacement'}
                              </button>
                            </div>

                            <div
                              style={{
                                whiteSpace: 'pre-wrap',
                                lineHeight: '1.8',
                                fontSize: '14.5px',
                                fontWeight: '500',
                                color: '#ecfdf5',
                                background: '#0b111e',
                                padding: '14px 16px',
                                borderRadius: '8px',
                                border: '1px solid #2d3748',
                              }}
                            >
                              {fixVal}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

              </div>
            )}

            {/* SECURIFY AI ASSIST SEARCH BAR (Interactive Report Q&A + Smart Suggestions) */}
            <div style={{ background: '#111827', border: '1px solid #2d3748', borderRadius: '16px', padding: '28px', boxShadow: '0 10px 25px rgba(0,0,0,0.45)' }}>
              <h3 style={{ color: '#c4b5fd', marginTop: 0, marginBottom: '16px', fontSize: '20px', fontWeight: 'bold' }}>
                Securify AI assist
              </h3>

              <form onSubmit={handleSearchSubmit} style={{ display: 'flex', gap: '12px' }}>
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Ask anything about the uploaded report..."
                  style={{
                    flex: 1,
                    padding: '16px 20px',
                    borderRadius: '10px',
                    border: '1px solid #374151',
                    background: '#161e2e',
                    color: '#f8fafc',
                    outline: 'none',
                    fontSize: '15px'
                  }}
                />
                <button
                  type="submit"
                  disabled={searchLoading}
                  style={{
                    padding: '16px 32px',
                    background: '#6366f1',
                    color: '#ffffff',
                    border: 'none',
                    borderRadius: '10px',
                    cursor: 'pointer',
                    fontWeight: '600',
                    fontSize: '15px'
                  }}
                >
                  {searchLoading ? 'Analyzing Report...' : 'Ask AI'}
                </button>
              </form>

              {searchResult && (
                <div style={{ marginTop: '24px', padding: '22px', background: '#161e2e', borderRadius: '12px', border: '1px solid #334155', color: '#f1f5f9' }}>
                  <strong style={{ color: '#a5b4fc', display: 'block', marginBottom: '12px', fontSize: '13px', textTransform: 'uppercase', letterSpacing: '0.6px' }}>
                    Securify AI Response:
                  </strong>
                  <FormattedAiResponse text={searchResult} />
                </div>
              )}
            </div>
          </div>

          {/* Right Column: View Full Report, Save Changes & Download as PDF Panel */}
          {showSideReport && (
            <div
              style={{
                minWidth: 0,
                position: 'sticky',
                top: '24px',
                background: '#111827',
                border: '1px solid #374151',
                borderRadius: '16px',
                padding: '20px',
                height: 'calc(100vh - 48px)',
                display: 'flex',
                flexDirection: 'column',
                boxShadow: '0 10px 30px rgba(0,0,0,0.45)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '10px',
                  paddingBottom: '14px',
                  marginBottom: '12px',
                  borderBottom: '1px solid #1f2937',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ fontWeight: '700', fontSize: '15px', color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  📄 {fileName || 'Report Document'}
                </div>

                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  {isPdfPreview && (
                    <button
                      type="button"
                      onClick={() => {
                        setSideViewMode('pdf');
                        setIsEditingReport(false);
                      }}
                      style={{
                        background: sideViewMode === 'pdf' && !isEditingReport ? '#4f46e5' : '#1f2937',
                        color: '#fff',
                        border: '1px solid #374151',
                        borderRadius: '7px',
                        padding: '6px 12px',
                        fontSize: '12px',
                        fontWeight: '600',
                        cursor: 'pointer',
                      }}
                    >
                      PDF View
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setIsEditingReport(true);
                      setSideViewMode('editor');
                    }}
                    style={{
                      background: isEditingReport || sideViewMode === 'editor' ? '#059669' : '#1f2937',
                      color: isEditingReport || sideViewMode === 'editor' ? '#ecfdf5' : '#6ee7b7',
                      border: '1px solid #10b981',
                      borderRadius: '7px',
                      padding: '6px 14px',
                      fontSize: '12px',
                      fontWeight: '700',
                      cursor: 'pointer',
                    }}
                  >
                    ✏️ Edit &amp; Replace Content
                  </button>

                  <button
                    type="button"
                    onClick={handleSaveReportChanges}
                    style={{
                      background: saveFeedback ? '#047857' : hasUnsavedChanges ? '#d97706' : '#1f2937',
                      color: '#ffffff',
                      border: hasUnsavedChanges ? '1px solid #fbbf24' : '1px solid #10b981',
                      borderRadius: '7px',
                      padding: '6px 14px',
                      fontSize: '12px',
                      fontWeight: '700',
                      cursor: 'pointer',
                    }}
                  >
                    {saveFeedback ? '✓ Saved!' : '💾 Save Changes'}
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadEditedPdf}
                    disabled={exportingPdf}
                    style={{
                      background: '#1e293b',
                      color: '#93c5fd',
                      border: '1px solid #3b82f6',
                      borderRadius: '7px',
                      padding: '6px 12px',
                      fontSize: '12px',
                      fontWeight: '700',
                      cursor: 'pointer',
                    }}
                  >
                    {exportingPdf ? 'Generating PDF...' : '⬇ Download Edited PDF'}
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowSideReport(false)}
                    style={{
                      background: '#1f2937',
                      color: '#d1d5db',
                      border: '1px solid #374151',
                      borderRadius: '8px',
                      padding: '6px 12px',
                      fontSize: '13px',
                      fontWeight: '600',
                      cursor: 'pointer',
                    }}
                  >
                    ✕ Close
                  </button>
                </div>
              </div>

              {appliedFixesLog.length > 0 && (
                <div
                  style={{
                    background: '#064e3b',
                    border: '1px solid #10b981',
                    borderRadius: '10px',
                    padding: '10px 14px',
                    marginBottom: '12px',
                    maxHeight: '130px',
                    overflowY: 'auto',
                  }}
                >
                  <div style={{ color: '#6ee7b7', fontSize: '12px', fontWeight: '800', textTransform: 'uppercase', marginBottom: '6px' }}>
                    Newly Applied Text ({appliedFixesLog.length}):
                  </div>
                  {appliedFixesLog.map((item, i) => (
                    <div
                      key={i}
                      style={{
                        color: '#ecfdf5',
                        fontSize: '13px',
                        lineHeight: '1.5',
                        background: '#091713',
                        padding: '6px 10px',
                        borderRadius: '6px',
                        marginBottom: i < appliedFixesLog.length - 1 ? '6px' : 0,
                        whiteSpace: 'pre-wrap',
                      }}
                    >
                      {item.exactFix}
                    </div>
                  ))}
                </div>
              )}

              <div style={{ flex: 1, minHeight: 0, borderRadius: '10px', background: '#0b0f19', border: '1px solid #1f2937', overflow: 'hidden' }}>
                {isPdfPreview && sideViewMode === 'pdf' && !isEditingReport ? (
                  <iframe
                    src={filePreviewUrl}
                    title={fileName || 'Report PDF Preview'}
                    style={{ width: '100%', height: '100%', border: 'none' }}
                  />
                ) : (
                  <div
                    style={{
                      width: '100%',
                      height: '100%',
                      position: 'relative',
                      overflowY: 'auto',
                    }}
                  >
                    <div
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        inset: 0,
                        padding: '18px',
                        background: '#0b0f19',
                        color: '#f8fafc',
                        fontFamily: 'system-ui, -apple-system, sans-serif',
                        fontSize: '14px',
                        lineHeight: '1.8',
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                        pointerEvents: 'none',
                        boxSizing: 'border-box',
                      }}
                    >
                      {renderHighlightedReportText(reportText, appliedFixesLog)}
                    </div>
                    <textarea
                      value={reportText}
                      onChange={(e) => {
                        setReportText(e.target.value);
                        setOriginalCharCount(e.target.value.length);
                        setHasUnsavedChanges(true);
                      }}
                      placeholder="Edit, add, or replace report content here..."
                      style={{
                        position: 'relative',
                        width: '100%',
                        minHeight: '100%',
                        padding: '18px',
                        background: 'transparent',
                        color: 'transparent',
                        caretColor: '#ffffff',
                        border: 'none',
                        outline: 'none',
                        resize: 'none',
                        fontFamily: 'system-ui, -apple-system, sans-serif',
                        fontSize: '14px',
                        lineHeight: '1.8',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

      </div>

      {/* Fixed Floating View Full Report Button (Always accessible even when scrolled down) */}
      {canViewReport && (
        <button
          type="button"
          onClick={handleToggleSideReport}
          style={{
            position: 'fixed',
            bottom: '24px',
            right: '24px',
            zIndex: 9999,
            background: showSideReport ? '#312e81' : '#4f46e5',
            color: '#ffffff',
            border: '1px solid #818cf8',
            padding: '12px 20px',
            borderRadius: '999px',
            cursor: 'pointer',
            fontWeight: '700',
            fontSize: '14px',
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
          }}
        >
          {showSideReport ? '✕ Hide Side Report' : '📄 View Full Report'}
        </button>
      )}
    </div>
  );
}

export default App;