# AI-Report-Reviewer

Security and compliance report review and auditing application featuring `backend/` and `frontend/` services, structured compliance checklists, and AI-assisted report review workflows.

## Project Structure

- `backend/` — API server, report review and scoring logic, and `backend/.env.example` template
- `frontend/` — Web interface for report review, compliance checks, and management workflows

## Environment Setup

1. Copy the backend environment template to a local `.env` file (never commit `.env` files with real secrets):
   ```bash
   cp backend/.env.example backend/.env