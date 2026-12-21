import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { fetchIssues, importIssues } from "../api/issues";
import { ago } from "../format";
import { Markdown } from "../markdown/Markdown";
import type { Project } from "../Sidebar";
import { showToast } from "../toast";
import type { Issue } from "../types";
import { GitHubIcon } from "./GitHubIcon";
import "../dialogs.css";

type State = "open" | "closed" | "all";
export interface IssueFilters { text: string; labels: string[]; assignee: string; milestone: string; state: State; unimported: boolean }
export const EMPTY_FILTERS: IssueFilters = { text: "", labels: [], assignee: "", milestone: "", state: "open", unimported: true };

export function filterIssues(issues: Issue[], f: IssueFilters): Issue[] {
  const needle = f.text.trim().replace(/^#/, "").toLowerCase();
  return issues.filter((i) =>
    (f.state === "all" || i.state === f.state) &&
    (!f.unimported || !i.task_id) &&
    (!needle || String(i.number) === needle || i.title.toLowerCase().includes(needle) || i.body.toLowerCase().includes(needle)) &&
    f.labels.every((l) => i.labels.includes(l)) &&
    (!f.assignee || i.assignees.includes(f.assignee)) &&
    (!f.milestone || i.milestone === f.milestone));
}

const distinct = (values: string[]) => [...new Set(values)].sort((a, b) => a.localeCompare(b));

function Row({ issue, checked, onToggle, onOpenTask }: { issue: Issue; checked: boolean; onToggle: () => void; onOpenTask: (id: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const imported = issue.task_id !== null;
  return <li className={`issue-row ${imported ? "imported" : ""} ${expanded ? "expanded" : ""}`}>
    <label className="issue-main">
      <input type="checkbox" checked={checked} disabled={imported} onChange={onToggle} aria-label={`Select issue #${issue.number}`} />
      <span className="issue-number">#{issue.number}</span>
      <span className="issue-title" title={issue.body ? issue.body.slice(0, 500) : undefined}>{issue.title}</span>
      {issue.labels.map((l) => <span key={l} className="badge issue-label">{l}</span>)}
      {imported && <button type="button" className="badge accent issue-imported" onClick={() => onOpenTask(issue.task_id!)}>imported · #{issue.task_id}</button>}
      <small className="issue-meta">{issue.state === "closed" && <span className="badge">closed</span>} {issue.author} · {ago(issue.created_at)}</small>
      <button type="button" className="quiet icon-btn" aria-expanded={expanded} aria-label={expanded ? "Hide body" : "Show body"} disabled={!issue.body}
        onClick={(e) => { e.preventDefault(); setExpanded((v) => !v); }}>{expanded ? <ChevronDown /> : <ChevronRight />}</button>
    </label>
    {expanded && <div className="issue-body"><Markdown text={issue.body} /></div>}
  </li>;
}

export function ImportIssuesDialog({ project, open, onClose, onOpenTask }: { project: Project; open: boolean; onClose: () => void; onOpenTask: (id: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [repo, setRepo] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<IssueFilters>(EMPTY_FILTERS);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [ready, setReady] = useState(false);
  const [comment, setComment] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = async (state: State) => {
    setIssues(null); setError(null);
    try {
      const r = await fetchIssues(project.id, state);
      setRepo(r.repo); setIssues(r.issues);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) { el.showModal(); setPicked(new Set()); void load(filters.state); }
    if (!open && el.open) el.close();
  }, [open]);
  const setState = (state: State) => { setFilters((f) => ({ ...f, state })); void load(state); };
  const shown = useMemo(() => (issues ? filterIssues(issues, filters) : []), [issues, filters]);
  const selectable = shown.filter((i) => !i.task_id);
  const allPicked = selectable.length > 0 && selectable.every((i) => picked.has(i.number));
  const toggleAll = () => setPicked((p) => {
    const next = new Set(p);
    if (allPicked) selectable.forEach((i) => next.delete(i.number)); else selectable.forEach((i) => next.add(i.number));
    return next;
  });
  const toggle = (n: number) => setPicked((p) => { const next = new Set(p); if (next.has(n)) next.delete(n); else next.add(n); return next; });
  const labels = distinct((issues ?? []).flatMap((i) => i.labels));
  const people = distinct((issues ?? []).flatMap((i) => i.assignees));
  const milestones = distinct((issues ?? []).flatMap((i) => (i.milestone ? [i.milestone] : [])));
  const submit = async () => {
    const ids = [...picked].filter((n) => issues?.some((i) => i.number === n && !i.task_id));
    if (!ids.length || busy) return;
    setBusy(true); setError(null);
    try {
      const r = await importIssues(project.id, { ids, status: ready ? "todo" : "backlog", comment });
      showToast({ text: `Imported ${r.created.length} issue${r.created.length === 1 ? "" : "s"}${r.skipped.length ? `, ${r.skipped.length} already imported` : ""}` });
      onClose();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return <dialog className="composer import-issues" ref={dialog} aria-labelledby="import-issues-heading" onCancel={(e) => { if (busy) e.preventDefault(); }} onClose={onClose}>
    <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <strong id="import-issues-heading"><GitHubIcon /> Import from GitHub issues{repo && <small> · {repo}</small>}</strong>
      <div className="issue-filters">
        <input className="input" type="search" placeholder="Search title, body or #number" aria-label="Search issues" value={filters.text} onChange={(e) => setFilters((f) => ({ ...f, text: e.target.value }))} />
        <select className="input" aria-label="State" value={filters.state} onChange={(e) => setState(e.target.value as State)}>
          <option value="open">Open</option><option value="closed">Closed</option><option value="all">Open and closed</option>
        </select>
        <select className="input" aria-label="Label" value="" onChange={(e) => { const l = e.target.value; if (l) setFilters((f) => ({ ...f, labels: f.labels.includes(l) ? f.labels : [...f.labels, l] })); }}>
          <option value="">Label…</option>{labels.filter((l) => !filters.labels.includes(l)).map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
        <select className="input" aria-label="Assignee" value={filters.assignee} onChange={(e) => setFilters((f) => ({ ...f, assignee: e.target.value }))}>
          <option value="">Any assignee</option>{people.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <select className="input" aria-label="Milestone" value={filters.milestone} onChange={(e) => setFilters((f) => ({ ...f, milestone: e.target.value }))}>
          <option value="">Any milestone</option>{milestones.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
        <label className="issue-toggle"><input type="checkbox" checked={filters.unimported} onChange={(e) => setFilters((f) => ({ ...f, unimported: e.target.checked }))} /> Not yet imported</label>
        <button type="button" className="quiet icon-btn" aria-label="Reload issues" disabled={issues === null} onClick={() => void load(filters.state)}><RefreshCw /></button>
      </div>
      {filters.labels.length > 0 && <div className="issue-chips">{filters.labels.map((l) => <button type="button" key={l} className="badge accent" aria-label={`Remove label filter ${l}`}
        onClick={() => setFilters((f) => ({ ...f, labels: f.labels.filter((x) => x !== l) }))}>{l} ×</button>)}</div>}
      {error && <div role="alert">{error}</div>}
      {!error && issues === null && <small>Loading issues from GitHub…</small>}
      {issues && <>
        <label className="issue-select-all">
          <input type="checkbox" checked={allPicked} disabled={!selectable.length} onChange={toggleAll} aria-label="Select all shown issues" />
          {shown.length} shown · {picked.size} selected
        </label>
        {shown.length === 0 ? <div>No issues match.</div> : <ul className="issue-list">{shown.map((i) => <Row key={i.number} issue={i} checked={picked.has(i.number)} onToggle={() => toggle(i.number)} onOpenTask={onOpenTask} />)}</ul>}
      </>}
      <div className="composer-options">
        <label className="issue-toggle" title="Todo cards without a person assigned start an agent automatically when a slot is free">
          <input type="checkbox" checked={ready} disabled={busy} onChange={(e) => setReady(e.target.checked)} /> Ready for pickup
        </label>
        <label className="issue-toggle" title="When the task reaches done, post a comment on the issue with the PR link">
          <input type="checkbox" checked={comment} disabled={busy} onChange={(e) => setComment(e.target.checked)} /> Comment on issue when done
        </label>
      </div>
      <div className="composer-options">
        <small>{ready ? "Goes to Todo; agents start when a slot is free" : "Goes to Backlog, unassigned"}</small>
        <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="primary" disabled={busy || picked.size === 0}>{busy ? "Importing…" : `Import ${picked.size || ""}`.trim()}</button>
      </div>
    </form>
  </dialog>;
}
