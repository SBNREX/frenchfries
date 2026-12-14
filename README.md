# Internship Finder

An internship search interface that accepts a student profile and displays live web results with source evidence. It is read-only: it does not log in, apply, register, or bypass CAPTCHAs. Results are not hardcoded or mocked in the running app.

The project follows [SPECS.md](SPECS.md). The UI uses shared API contracts from [frontend/src/types/api.ts](frontend/src/types/api.ts).

## Current implementation

The React/Vite frontend submits a typed search request to FastAPI, listens to the run's server-sent events, and displays progress, result cards, evidence, coverage, source failures, filters, and CSV/JSON export controls.

The backend currently provides a thin live-search path:

1. FastAPI validates the profile and creates a run.
2. The orchestrator builds one fallback query from preferred roles, skills, and location.
3. TinyFish Search returns candidate URLs; TinyFish Fetch reads up to ten candidate pages.
4. The thin extractor accepts a candidate title only when its text appears on the fetched page and attaches that title as evidence.

The current backend does not yet complete the pipeline described in the specification. A result is not necessarily a verified internship. See [Known limits](#known-limits).

## Architecture

```text
React + Vite
  POST /api/searches
  GET  /api/searches/{run_id}/events (SSE)
  GET  /api/searches/{run_id}
  GET  /api/searches/{run_id}/export
          |
FastAPI -> SearchOrchestrator -> TinyFish Search -> TinyFish Fetch
                                    |
                              source page text
```

The frontend's development server proxies `/api` to `http://localhost:8000`. Scraped content is rendered as text, not HTML. The current backend keeps run state in process memory; SQLite is not connected to the active run path.

## Setup and environment

Python 3.11 and Node.js 20.19+ or 22.12+ are recommended.

Copy `.env.example` to `.env` and set credentials locally. Do not commit `.env` or put keys in frontend configuration.

| Variable | Required now | Current use |
| --- | --- | --- |
| `TINYFISH_API_KEY` | Yes | TinyFish Search and Fetch calls |
| `XAI_API_KEY` | No | Accepted by settings, but Grok is not called by the current orchestrator |
| `XAI_MODEL` | No | Accepted by settings, but not used by the current run path |
| `DB_PATH` | No | Defaults to `data/internship.sqlite`; persistence is not implemented |
| `MAX_AGENT_RUNS` | No | Defaults to 4; Agent is not called by the current run path |

## Run locally

From the repository root, start the backend in one terminal:

```sh
python3.11 -m pip install fastapi "pydantic>=2" httpx uvicorn pytest
cp .env.example .env
# Add your TinyFish API key to .env.
set -a
source .env
set +a
PYTHONPATH=backend python3.11 -m uvicorn app.main:app --reload --port 8000
```

In another terminal, start the frontend:

```sh
cd frontend
npm install
npm run dev
```

Open the local URL printed by Vite, normally `http://localhost:5173`. To create a production frontend build, run `npm run build` in `frontend/`.

Run backend tests from the repository root:

```sh
PYTHONPATH=backend python3.11 -m pytest -q backend/tests
```

The Section 13 acceptance tests are offline and use fixtures only under `backend/tests/`. They include assertions for features that are not implemented yet; failures are intentional signals of current gaps, not reasons to substitute mocked runtime results.

Latest local run on Python 3.11: **20 passed, 7 failed**. The failures identify missing target-specific discovery, profile ranking, cross-post de-duplication, full-time/CAPTCHA classification, per-URL timeout reporting, and complete CSV fields.

## TinyFish usage

- **Search** is used by the current orchestrator to discover candidate URLs from the profile-derived fallback query. Search snippets are leads only, not evidence.
- **Fetch** is used to retrieve candidate pages. The current thin extractor checks that the selected title occurs in fetched text before attaching title evidence.
- **Agent** is available in the client but is not called by the current orchestrator. There is no pagination, scrolling, login, CAPTCHA handling, or browser automation in the active search path.

## Known limits

- The planner, extraction, normalisation, ranking, verification, and presentation stage modules are placeholders. The active orchestrator does not call Grok.
- Search currently issues one fallback query for every mode. Target-company input is validated but is not used to constrain discovery.
- At most ten search candidates are fetched. Candidate source types currently default to `platform`; there is no cross-post merge or authoritative-source selection.
- Only a title may be extracted. Company, location, deadline, stipend, eligibility, application link, and skills are generally `not stated`; results remain `unverified` and match scores remain unset.
- Expired dates, full-time roles, login/CAPTCHA pages, and injected page instructions do not have the full classification/verification gates specified in the pipeline. TinyFish per-URL `errors[]` are not currently converted into individual source failures.
- JSON export returns the listing model. CSV export currently contains only a subset of its fields, although formula-leading cells are escaped.
- `config/sources.yaml` is intentionally empty. No company names belong there.
- The frontend requires a reachable backend and a server-side TinyFish key. If settings are missing, the API reports an error; the UI does not invent results.

## Demo and submission status

The intended demo sequence from the specification is:

1. Submit a Hybrid profile and show live progress.
2. Open a result's evidence and follow its source page.
3. Search a second profile and compare rankings.
4. Try Targets mode with a company supplied by the judge.
5. Show a failed source reported without bypassing a block.
6. Export results.

At present, only the form, progress stream, thin title evidence, failure display, and export controls are implemented end-to-end. Profile-based ranking, target-only discovery, complete evidence, verification, and full-schema CSV remain unfinished and should not be presented as working. No recorded live-run fallback is committed.
