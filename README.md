# Internship Finder

The frontend provides a live-search form, SSE progress, result cards, evidence, coverage and source failures. It does not contain sample listings. Search results come only from the backend API.

The specification is [SPECS.md](SPECS.md).

## Setup

Copy `.env.example` to `.env` and fill it in locally. Do not commit `.env`.

| Variable | Purpose |
| --- | --- |
| `TINYFISH_API_KEY` | TinyFish Search, Fetch, and Agent |
| `XAI_API_KEY` | xAI API |
| `XAI_MODEL` | Model id from the xAI console |
| `DB_PATH` | SQLite file path |
| `MAX_AGENT_RUNS` | Agent-run budget. Default in the spec is 4 |

The backend package is `backend/app`. Put `backend` on `PYTHONPATH` before importing `app`. Frontend API types live in `frontend/src/types/api.ts`.

## What works

The frontend posts `SearchRequest` to `/api/searches`, listens for the documented SSE events, and renders snapshots and listings using the shared TypeScript API types. It also exposes the backend's CSV and JSON export routes. The Vite development server proxies `/api` to `http://localhost:8000`.

The current backend includes a live TinyFish discovery/fetch thin slice; the complete extraction, ranking, verification, and export pipeline described in the specification is not yet implemented. Configure the backend API key before starting it; the frontend reports backend errors rather than substituting example results.

## Run locally

1. In one terminal, configure and start the backend from the repository root:

   ```sh
   python -m pip install fastapi "pydantic>=2" httpx uvicorn
   cp .env.example .env
   # Add your TinyFish API key to .env, then export the variables in this terminal.
   set -a
   source .env
   set +a
   PYTHONPATH=backend python -m uvicorn app.main:app --reload --port 8000
   ```

   API keys stay in the backend environment; do not put them in the frontend.

2. In another terminal:

   ```sh
   cd frontend
   npm install
   npm run dev
   ```

   Use Node.js 20.19+ or 22.12+. Open the local URL printed by Vite (normally `http://localhost:5173`). To build the frontend for production, run `npm run build` in `frontend/`.
