import { useEffect, useMemo, useRef, useState } from "react";
import type {
  Listing,
  ListingStatus,
  RunStats,
  SearchAccepted,
  SearchEvent,
  SearchMode,
  SearchRequest,
  SearchSnapshot,
  SourceFailure,
  StageId,
  WorkModePreference,
} from "./types/api";

const STAGES: { id: StageId; label: string }[] = [
  { id: "profile", label: "Profile" },
  { id: "discovery", label: "Discovery" },
  { id: "extraction", label: "Extraction" },
  { id: "normalise", label: "De-duplicate" },
  { id: "rank", label: "Rank" },
  { id: "verify", label: "Verify" },
  { id: "present", label: "Results" },
];

const MODES: {
  id: SearchMode;
  title: string;
  description: string;
}[] = [
  {
    id: "discover",
    title: "Discover",
    description: "Widest search, built from your profile and preferences.",
  },
  {
    id: "hybrid",
    title: "Hybrid",
    description: "Balances broad discovery with your target companies.",
  },
  {
    id: "targets",
    title: "Targets",
    description: "Most precise; search only companies or career URLs you enter.",
  },
];

const STATUS_LABELS: Record<ListingStatus, string> = {
  open: "Open",
  closed: "Closed",
  unverified: "Unverified",
};

type FormValues = {
  profileText: string;
  degree: string;
  gradYear: string;
  skills: string;
  preferredRoles: string;
  targets: string;
  locations: string;
  workModes: WorkModePreference[];
  minDuration: string;
  minStipend: string;
  domains: string;
};

const INITIAL_FORM: FormValues = {
  profileText: "",
  degree: "",
  gradYear: String(new Date().getFullYear() + 1),
  skills: "",
  preferredRoles: "",
  targets: "",
  locations: "",
  workModes: [],
  minDuration: "",
  minStipend: "",
  domains: "",
};

function splitList(value: string): string[] {
  return value
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

async function responseError(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  if (typeof body === "object" && body !== null && "detail" in body) {
    const detail = (body as { detail: unknown }).detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      return detail
        .map((item) => {
          if (typeof item === "object" && item !== null && "msg" in item) {
            return String((item as { msg: unknown }).msg);
          }
          return String(item);
        })
        .join("; ");
    }
    return String(detail);
  }
  return `Request failed (${response.status} ${response.statusText}).`;
}

function hostFromUrl(value: string): string {
  try {
    return new URL(value).hostname;
  } catch {
    return value;
  }
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function App() {
  const [form, setForm] = useState<FormValues>(INITIAL_FORM);
  const [mode, setMode] = useState<SearchMode>("hybrid");
  const [snapshot, setSnapshot] = useState<SearchSnapshot | null>(null);
  const [previousRun, setPreviousRun] = useState<SearchSnapshot | null>(null);
  const [activeStage, setActiveStage] = useState<StageId | null>(null);
  const [sourcesFound, setSourcesFound] = useState(0);
  const [formError, setFormError] = useState("");
  const [streamNotice, setStreamNotice] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [queryFilter, setQueryFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<ListingStatus | "all">("all");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const eventSourceRef = useRef<EventSource | null>(null);

  useEffect(
    () => () => {
      eventSourceRef.current?.close();
    },
    [],
  );

  const isRunning = snapshot?.state === "running";
  const filteredListings = useMemo(() => {
    const query = queryFilter.trim().toLowerCase();
    return (snapshot?.listings ?? []).filter((listing) => {
      const matchesQuery =
        query === "" ||
        `${listing.company} ${listing.role_title} ${listing.location}`
          .toLowerCase()
          .includes(query);
      return (
        matchesQuery &&
        (statusFilter === "all" || listing.status === statusFilter) &&
        (sourceFilter === "all" || listing.source_type === sourceFilter)
      );
    });
  }, [queryFilter, snapshot?.listings, sourceFilter, statusFilter]);

  function updateForm<K extends keyof FormValues>(key: K, value: FormValues[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function applyEvent(event: SearchEvent) {
    switch (event.event) {
      case "stage_started":
        setActiveStage(event.stage);
        setStreamNotice("");
        break;
      case "source_found":
        setSourcesFound((current) => current + 1);
        break;
      case "listing_added":
      case "listing_updated":
        setSnapshot((current) => {
          if (!current) return current;
          const listings = current.listings.filter(
            (listing) => listing.id !== event.listing.id,
          );
          return { ...current, listings: [...listings, event.listing] };
        });
        break;
      case "source_failed":
        setSnapshot((current) => {
          if (!current) return current;
          const failures = current.failures.some(
            (failure) =>
              failure.url === event.failure.url &&
              failure.code === event.failure.code &&
              failure.timestamp === event.failure.timestamp,
          )
            ? current.failures
            : [...current.failures, event.failure];
          return { ...current, failures };
        });
        break;
      case "stats":
        setSnapshot((current) =>
          current ? { ...current, stats: event.stats } : current,
        );
        break;
      case "run_completed":
        setSnapshot((current) =>
          current ? { ...current, state: "completed" } : current,
        );
        setActiveStage("present");
        setStreamNotice("");
        eventSourceRef.current?.close();
        eventSourceRef.current = null;
        break;
    }
  }

  function connectToEvents(runId: string) {
    const source = new EventSource(`/api/searches/${encodeURIComponent(runId)}/events`);
    eventSourceRef.current = source;
    const eventNames: SearchEvent["event"][] = [
      "stage_started",
      "source_found",
      "listing_added",
      "listing_updated",
      "source_failed",
      "stats",
      "run_completed",
    ];

    for (const eventName of eventNames) {
      source.addEventListener(eventName, (message) => {
        try {
          applyEvent(JSON.parse((message as MessageEvent<string>).data) as SearchEvent);
        } catch {
          setStreamNotice("A progress update could not be read. Waiting for the next update.");
        }
      });
    }

    source.onerror = () => {
      setStreamNotice("Progress connection interrupted; reconnecting automatically.");
    };
  }

  async function submitSearch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    setStreamNotice("");
    const targetCompanies = splitList(form.targets);

    if (mode !== "discover" && targetCompanies.length === 0) {
      setFormError("Add at least one target company or public careers URL for this mode.");
      return;
    }

    const gradYear = Number(form.gradYear);
    if (!Number.isInteger(gradYear)) {
      setFormError("Enter a valid graduation year.");
      return;
    }

    if (
      (form.minDuration !== "" &&
        (!Number.isInteger(Number(form.minDuration)) || Number(form.minDuration) < 0)) ||
      (form.minStipend !== "" &&
        (!Number.isInteger(Number(form.minStipend)) || Number(form.minStipend) < 0))
    ) {
      setFormError("Minimum duration and stipend must be non-negative whole numbers.");
      return;
    }

    const request: SearchRequest = {
      mode,
      profile_text: form.profileText.trim(),
      degree: form.degree.trim(),
      grad_year: gradYear,
      skills: splitList(form.skills),
      preferred_roles: splitList(form.preferredRoles),
      target_companies: targetCompanies,
      locations: splitList(form.locations),
      work_modes: form.workModes,
      min_duration_months:
        form.minDuration === "" ? null : Number(form.minDuration),
      min_stipend_inr: form.minStipend === "" ? null : Number(form.minStipend),
      domains: splitList(form.domains),
    };

    if (!request.profile_text || !request.degree) {
      setFormError("Profile and degree are required.");
      return;
    }

    eventSourceRef.current?.close();
    eventSourceRef.current = null;
    if (snapshot) setPreviousRun(snapshot);
    setSnapshot(null);
    setActiveStage(null);
    setSourcesFound(0);
    setIsSubmitting(true);

    try {
      const response = await fetch("/api/searches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      if (!response.ok) throw new Error(await responseError(response));

      const accepted = (await response.json()) as SearchAccepted;
      const snapshotResponse = await fetch(
        `/api/searches/${encodeURIComponent(accepted.run_id)}`,
      );
      if (!snapshotResponse.ok) throw new Error(await responseError(snapshotResponse));

      const initialSnapshot = (await snapshotResponse.json()) as SearchSnapshot;
      setSnapshot(initialSnapshot);
      connectToEvents(accepted.run_id);
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "The search could not be started.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  async function cancelSearch() {
    if (!snapshot || snapshot.state !== "running") return;
    try {
      const response = await fetch(
        `/api/searches/${encodeURIComponent(snapshot.run_id)}`,
        { method: "DELETE" },
      );
      if (!response.ok) throw new Error(await responseError(response));
      eventSourceRef.current?.close();
      eventSourceRef.current = null;
      setSnapshot((current) =>
        current ? { ...current, state: "cancelled" } : current,
      );
      setStreamNotice("");
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "The run could not be cancelled.",
      );
    }
  }

  function toggleWorkMode(workMode: WorkModePreference) {
    const selected = form.workModes.includes(workMode);
    updateForm(
      "workModes",
      selected
        ? form.workModes.filter((item) => item !== workMode)
        : [...form.workModes, workMode],
    );
  }

  const activeStageIndex = activeStage
    ? STAGES.findIndex((stage) => stage.id === activeStage)
    : -1;
  const completedStageIndex =
    snapshot?.state === "completed" ? STAGES.length - 1 : activeStageIndex - 1;
  const exportUrl = snapshot
    ? `/api/searches/${encodeURIComponent(snapshot.run_id)}/export`
    : "";

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="wordmark" href="/" aria-label="Internship Finder home">
          <span className="wordmark-icon" aria-hidden="true">if</span>
          <span>Internship Finder</span>
        </a>
        <span className="topbar-note">Live search · Read-only results</span>
      </header>

      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">YOUR NEXT STEP STARTS HERE</p>
          <h1>Find work that<br /><span>fits your future.</span></h1>
          <p className="hero-description">
            Search live internship sources against your profile. Every result is
            presented with its source and current verification status.
          </p>
        </div>
        <div className="hero-mark" aria-hidden="true">
          <span className="orbit orbit-one" />
          <span className="orbit orbit-two" />
          <span className="orbit orbit-three" />
          <span className="hero-star">✳</span>
        </div>
      </section>

      <section className="section-block search-section" aria-labelledby="search-title">
        <div className="section-heading">
          <div>
            <p className="eyebrow">01 / TELL US WHAT YOU’RE LOOKING FOR</p>
            <h2 id="search-title">Build your search</h2>
          </div>
          <span className="required-note">* Required fields</span>
        </div>

        <form className="search-form" onSubmit={submitSearch}>
          <fieldset className="mode-fieldset">
            <legend>Choose a search mode</legend>
            <div className="mode-grid">
              {MODES.map((item) => (
                <button
                  type="button"
                  className={`mode-card ${mode === item.id ? "selected" : ""}`}
                  key={item.id}
                  aria-pressed={mode === item.id}
                  onClick={() => setMode(item.id)}
                >
                  <span className="mode-card-top">
                    <span className="radio-dot" />
                    <span className="mode-title">{item.title}</span>
                  </span>
                  <span className="mode-description">{item.description}</span>
                </button>
              ))}
            </div>
          </fieldset>

          <div className="form-grid">
            <label className="field field-wide">
              <span>Your profile <b>*</b></span>
              <textarea
                rows={4}
                value={form.profileText}
                onChange={(event) => updateForm("profileText", event.target.value)}
                placeholder="Describe your background, interests, and the kind of internship you want."
                required
              />
              <small>Keep it relevant to your study and career goals.</small>
            </label>

            <label className="field">
              <span>Degree or programme <b>*</b></span>
              <input
                value={form.degree}
                onChange={(event) => updateForm("degree", event.target.value)}
                placeholder="e.g. Computer Science"
                required
              />
            </label>
            <label className="field">
              <span>Graduation year <b>*</b></span>
              <input
                type="number"
                step="1"
                value={form.gradYear}
                onChange={(event) => updateForm("gradYear", event.target.value)}
                required
              />
            </label>

            <label className="field">
              <span>Skills</span>
              <textarea
                rows={2}
                value={form.skills}
                onChange={(event) => updateForm("skills", event.target.value)}
                placeholder="Separate skills with commas"
              />
            </label>
            <label className="field">
              <span>Preferred roles</span>
              <textarea
                rows={2}
                value={form.preferredRoles}
                onChange={(event) => updateForm("preferredRoles", event.target.value)}
                placeholder="Separate roles with commas"
              />
            </label>

            <label className="field field-wide">
              <span>Target companies or careers URLs {mode !== "discover" && <b>*</b>}</span>
              <textarea
                rows={2}
                value={form.targets}
                onChange={(event) => updateForm("targets", event.target.value)}
                placeholder="Add names or public http(s) careers URLs, separated by commas"
              />
              <small>Required for Hybrid and Targets. Leave blank for Discover.</small>
            </label>

            <label className="field">
              <span>Preferred locations</span>
              <input
                value={form.locations}
                onChange={(event) => updateForm("locations", event.target.value)}
                placeholder="Separate locations with commas"
              />
            </label>
            <fieldset className="field work-mode-field">
              <legend>Work modes</legend>
              <div className="checkbox-row">
                {(["onsite", "hybrid", "remote"] as const).map((item) => (
                  <label className="checkbox-label" key={item}>
                    <input
                      type="checkbox"
                      checked={form.workModes.includes(item)}
                      onChange={() => toggleWorkMode(item)}
                    />
                    <span>{item}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <label className="field">
              <span>Minimum duration <i>(months)</i></span>
              <input
                type="number"
                min="0"
                step="1"
                value={form.minDuration}
                onChange={(event) => updateForm("minDuration", event.target.value)}
                placeholder="No minimum"
              />
            </label>
            <label className="field">
              <span>Minimum stipend <i>(INR / month)</i></span>
              <input
                type="number"
                min="0"
                step="1"
                value={form.minStipend}
                onChange={(event) => updateForm("minStipend", event.target.value)}
                placeholder="No minimum"
              />
            </label>

            <label className="field field-wide">
              <span>Preferred domains</span>
              <input
                value={form.domains}
                onChange={(event) => updateForm("domains", event.target.value)}
                placeholder="Domains only, separated by commas"
              />
            </label>
          </div>

          {formError && (
            <p className="notice notice-error" role="alert">{formError}</p>
          )}
          <div className="form-actions">
            <p>Your profile is used for this search session only.</p>
            <button className="button button-primary" type="submit" disabled={isSubmitting || isRunning}>
              {isSubmitting ? "Starting search…" : isRunning ? "Search in progress" : "Find internships"}
              {!isSubmitting && !isRunning && <span aria-hidden="true">↗</span>}
            </button>
          </div>
        </form>
      </section>

      {snapshot && (
        <section className="section-block run-section" aria-labelledby="progress-title">
          <div className="section-heading">
            <div>
              <p className="eyebrow">02 / LIVE SEARCH</p>
              <h2 id="progress-title">Your search, in motion</h2>
            </div>
            <div className="run-controls">
              <span className={`run-state state-${snapshot.state}`}>
                <span className="state-dot" />
                {snapshot.state === "running" ? "Searching live sources" : snapshot.state}
              </span>
              {isRunning && (
                <button className="button button-secondary button-small" onClick={cancelSearch}>
                  Cancel run
                </button>
              )}
            </div>
          </div>

          <div className="progress-card">
            <div className="stage-track" aria-label="Search pipeline progress">
              {STAGES.map((stage, index) => {
                const isComplete = index <= completedStageIndex;
                const isActive = index === activeStageIndex && snapshot.state === "running";
                return (
                  <div className="stage" key={stage.id}>
                    <span className={`stage-marker ${isComplete ? "complete" : ""} ${isActive ? "active" : ""}`}>
                      {isComplete ? "✓" : String(index + 1).padStart(2, "0")}
                    </span>
                    <span className={`stage-label ${isActive ? "current" : ""}`}>{stage.label}</span>
                  </div>
                );
              })}
            </div>
            <div className="metrics-row">
              <Metric label="Searches" value={snapshot.stats.searches} />
              <Metric label="Pages fetched" value={snapshot.stats.pages_fetched} />
              <Metric label="Agent runs" value={snapshot.stats.agent_runs} />
              <Metric label="Sources found" value={sourcesFound} />
              <Metric label="Elapsed" value={`${snapshot.stats.elapsed_seconds.toFixed(1)}s`} />
            </div>
          </div>
          {streamNotice && <p className="notice notice-neutral" role="status">{streamNotice}</p>}
        </section>
      )}

      {previousRun && snapshot && (
        <section className="compare-strip" aria-label="Previous run comparison">
          <span className="compare-icon" aria-hidden="true">↗</span>
          <div>
            <strong>Previous search</strong>
            <span>
              {previousRun.listings.length} result{previousRun.listings.length === 1 ? "" : "s"} ·{" "}
              {previousRun.mode}
            </span>
          </div>
          <span className="compare-arrow" aria-hidden="true">→</span>
          <div>
            <strong>Current search</strong>
            <span>
              {snapshot.listings.length} result{snapshot.listings.length === 1 ? "" : "s"} ·{" "}
              {snapshot.mode}
            </span>
          </div>
        </section>
      )}

      {snapshot && (
        <section className="section-block results-section" aria-labelledby="results-title">
          <div className="section-heading results-heading">
            <div>
              <p className="eyebrow">03 / VERIFIED AGAINST SOURCES</p>
              <h2 id="results-title">Internship matches <span className="heading-count">{snapshot.listings.length}</span></h2>
            </div>
            <div className="export-actions">
              <a className={`button button-secondary button-small ${snapshot.listings.length === 0 ? "disabled" : ""}`} href={`${exportUrl}?format=csv`} aria-disabled={snapshot.listings.length === 0}>
                Export CSV <span aria-hidden="true">↓</span>
              </a>
              <a className={`button button-secondary button-small ${snapshot.listings.length === 0 ? "disabled" : ""}`} href={`${exportUrl}?format=json`} aria-disabled={snapshot.listings.length === 0}>
                Export JSON <span aria-hidden="true">↓</span>
              </a>
            </div>
          </div>

          <CoveragePanel stats={snapshot.stats} failures={snapshot.failures} />

          {snapshot.listings.length > 0 && (
            <div className="filter-bar">
              <label className="filter-search">
                <span className="sr-only">Filter results</span>
                <span aria-hidden="true">⌕</span>
                <input
                  value={queryFilter}
                  onChange={(event) => setQueryFilter(event.target.value)}
                  placeholder="Filter by role, company, location"
                />
              </label>
              <label className="filter-select">
                <span className="sr-only">Filter by status</span>
                <select
                  value={statusFilter}
                  onChange={(event) => setStatusFilter(event.target.value as ListingStatus | "all")}
                >
                  <option value="all">All statuses</option>
                  <option value="open">Open</option>
                  <option value="closed">Closed</option>
                  <option value="unverified">Unverified</option>
                </select>
              </label>
              <label className="filter-select">
                <span className="sr-only">Filter by source type</span>
                <select value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)}>
                  <option value="all">All source types</option>
                  <option value="official">Official</option>
                  <option value="ats">ATS</option>
                  <option value="platform">Platform</option>
                </select>
              </label>
            </div>
          )}

          {snapshot.listings.length === 0 ? (
            <div className="empty-state">
              <span className="empty-symbol" aria-hidden="true">↗</span>
              <h3>{snapshot.state === "running" ? "Looking for relevant postings" : "No listings to show"}</h3>
              <p>
                {snapshot.state === "running"
                  ? "Results will appear here as pages are read and checked."
                  : snapshot.failures.length > 0
                    ? "The sources could not be completed for this run. Review the failure details above, then try again."
                    : "No listings were returned by the live sources. Try broadening your roles, skills, locations, or search mode."}
              </p>
            </div>
          ) : filteredListings.length === 0 ? (
            <div className="empty-state compact-empty">
              <h3>No results match these filters</h3>
              <p>Clear or broaden the filters to see the other listings from this run.</p>
            </div>
          ) : (
            <div className="listing-grid">
              {filteredListings.map((listing) => (
                <ListingCard key={listing.id} listing={listing} />
              ))}
            </div>
          )}
        </section>
      )}

      <footer className="footer">
        <span>Internship Finder</span>
        <span>Information is sourced live. Always confirm details on the original posting.</span>
      </footer>
    </main>
  );
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="metric">
      <span className="metric-value">{value}</span>
      <span className="metric-label">{label}</span>
    </div>
  );
}

function CoveragePanel({
  stats,
  failures,
}: {
  stats: RunStats;
  failures: SourceFailure[];
}) {
  const coverage = stats.coverage_by_source_type;
  return (
    <div className="coverage-panel">
      <div className="coverage-summary">
        <div>
          <span className="panel-label">Coverage by source</span>
          <div className="coverage-counts">
            <span><i className="source-key official" />Official <b>{coverage.official}</b></span>
            <span><i className="source-key ats" />ATS <b>{coverage.ats}</b></span>
            <span><i className="source-key platform" />Platform <b>{coverage.platform}</b></span>
          </div>
        </div>
        <div className="failure-count">
          <span className="panel-label">Source failures</span>
          <strong>{failures.length}</strong>
        </div>
      </div>
      {failures.length > 0 && (
        <details className="failure-details">
          <summary>Review failed sources <span>({failures.length})</span></summary>
          <ul>
            {failures.map((failure, index) => (
              <li key={`${failure.url}-${failure.code}-${index}`}>
                <div>
                  <strong>{failure.code}</strong>
                  <span>{failure.stage} · {formatDate(failure.timestamp)}</span>
                </div>
                <p>{failure.message}</p>
                <a href={failure.url} target="_blank" rel="noreferrer">{failure.url}</a>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function ListingCard({ listing }: { listing: Listing }) {
  const rationale = listing.match_rationale;
  const matched = rationale?.matched ?? [];
  const missing = rationale?.missing ?? [];
  const scoreBreakdown = listing.score_breakdown;
  const applicationUrl =
    listing.apply_url !== "not stated" ? listing.apply_url : null;

  return (
    <article className="listing-card">
      <div className="listing-card-top">
        <span className={`status-badge status-${listing.status}`}>
          <span className="status-dot" />
          {STATUS_LABELS[listing.status]}
        </span>
        {listing.match_score !== null && (
          <div className="score-pill">
            <strong>{Math.round(listing.match_score)}</strong>
            <span>match</span>
            {listing.target_boost ? <small>+{listing.target_boost} target boost</small> : null}
          </div>
        )}
      </div>

      <p className="listing-company">{listing.company}</p>
      <h3>{listing.role_title}</h3>
      <div className="listing-source">
        <span className={`source-pill source-${listing.source_type}`}>{listing.source_type}</span>
        <a href={listing.source_url} target="_blank" rel="noreferrer">
          {hostFromUrl(listing.source_url)} <span aria-hidden="true">↗</span>
        </a>
      </div>

      <dl className="listing-facts">
        <div><dt>Location</dt><dd>{listing.location}</dd></div>
        <div><dt>Deadline</dt><dd>{listing.deadline}</dd></div>
        <div><dt>Stipend</dt><dd>{listing.stipend}</dd></div>
        <div><dt>Work mode</dt><dd>{listing.work_mode.replace("_", " ")}</dd></div>
        <div><dt>Duration</dt><dd>{listing.duration}</dd></div>
        <div><dt>Retrieved</dt><dd>{formatDate(listing.retrieved_at)}</dd></div>
      </dl>

      {(matched.length > 0 || missing.length > 0) && (
        <div className="skills-preview">
          {matched.length > 0 && (
            <div>
              <span className="skill-label">Matched</span>
              <div className="skill-tags">
                {matched.map((skill) => <span className="skill-tag matched" key={`matched-${skill}`}>{skill}</span>)}
              </div>
            </div>
          )}
          {missing.length > 0 && (
            <div>
              <span className="skill-label">Missing</span>
              <div className="skill-tags">
                {missing.map((skill) => <span className="skill-tag missing" key={`missing-${skill}`}>{skill}</span>)}
              </div>
            </div>
          )}
        </div>
      )}

      <details className="evidence-drawer">
        <summary>Evidence &amp; score details <span aria-hidden="true">⌄</span></summary>
        {rationale && (
          <div className="rationale-block">
            <span className="detail-label">Match rationale</span>
            <p>{rationale.reason}</p>
          </div>
        )}
        {scoreBreakdown && (
          <div className="score-breakdown">
            <span className="detail-label">Score breakdown</span>
            {Object.entries(scoreBreakdown).map(([label, points]) => (
              <div className="score-row" key={label}>
                <span>{label.replaceAll("_", " ")}</span><b>{points}</b>
              </div>
            ))}
          </div>
        )}
        {Object.keys(listing.evidence).length > 0 ? (
          <div className="evidence-list">
            <span className="detail-label">Source evidence</span>
            {Object.entries(listing.evidence).map(([field, item]) => (
              <blockquote key={field}>
                <span>{field.replaceAll("_", " ")}</span>
                <p>“{item.quote}”</p>
                <a href={item.url} target="_blank" rel="noreferrer">View source ↗</a>
              </blockquote>
            ))}
          </div>
        ) : (
          <p className="no-evidence">No field evidence was provided for this listing.</p>
        )}
      </details>

      <div className="listing-card-bottom">
        {applicationUrl ? (
          <a className="button button-primary apply-button" href={applicationUrl} target="_blank" rel="noreferrer">
            View application <span aria-hidden="true">↗</span>
          </a>
        ) : (
          <span className="link-not-stated">Application link not stated</span>
        )}
        <span className="confidence-label">
          Confidence {listing.confidence === null ? "unverified" : `${Math.round(listing.confidence * 100)}%`}
        </span>
      </div>
    </article>
  );
}

export default App;
