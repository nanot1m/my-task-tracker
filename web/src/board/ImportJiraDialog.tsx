import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import type { JiraFilters } from "../../../src/jira-import";
import { fetchJiraIssues, fetchJiraStatus, importJiraIssues, type JiraStatus } from "../api/jira";
import { ago } from "../format";
import { Markdown } from "../markdown/Markdown";
import type { Project } from "../Sidebar";
import { showToast } from "../toast";
import type { JiraIssue } from "../types";
import { JiraIcon } from "./JiraIcon";
import "../dialogs.css";

export interface JiraDialogFilters extends JiraFilters { jql: string; unimported: boolean }
export const EMPTY_FILTERS: JiraDialogFilters = { jql: "", project: "", type: "", status_category: undefined, assignee: "", sprint: "", labels: [], text: "", unimported: true };
const CATEGORY_LABELS = { new: "To Do", indeterminate: "In Progress", done: "Done" } as const;

export const visibleIssues = (issues: JiraIssue[], unimported: boolean) => (unimported ? issues.filter((i) => !i.task_id) : issues);
const distinct = (values: (string | null)[]) => [...new Set(values.filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b));

function Row({ issue, checked, onToggle, onOpenTask }: { issue: JiraIssue; checked: boolean; onToggle: () => void; onOpenTask: (id: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const imported = issue.task_id !== null;
  return <li className={`issue-row jira-row ${imported ? "imported" : ""} ${expanded ? "expanded" : ""}`}>
    <label className="issue-main">
      <input type="checkbox" checked={checked} disabled={imported} onChange={onToggle} aria-label={`Select ${issue.key}`} />
      {issue.type_icon ? <img className="jira-type" src={issue.type_icon} alt="" title={issue.type} /> : <span className="badge" title="Issue type">{issue.type}</span>}
      <a className="jira-key" href={issue.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{issue.key}</a>
      <span className="issue-title" title={issue.description ? issue.description.slice(0, 500) : undefined}>{issue.summary}</span>
      <span className={`badge jira-status ${issue.status_category}`}>{issue.status}</span>
      {issue.priority && <span className="badge" title="Priority">{issue.priority}</span>}
      {issue.labels.map((l) => <span key={l} className="badge issue-label">{l}</span>)}
      {imported && <button type="button" className="badge accent issue-imported" onClick={() => onOpenTask(issue.task_id!)}>imported · #{issue.task_id}</button>}
      <small className="issue-meta">{issue.assignee ?? "unassigned"} · {ago(issue.updated_at)}</small>
      <button type="button" className="quiet icon-btn" aria-expanded={expanded} aria-label={expanded ? "Hide description" : "Show description"} disabled={!issue.description}
        onClick={(e) => { e.preventDefault(); setExpanded((v) => !v); }}>{expanded ? <ChevronDown /> : <ChevronRight />}</button>
    </label>
    {expanded && <div className="issue-body"><Markdown text={issue.description} /></div>}
  </li>;
}

export function ImportJiraDialog({ project, open, onClose, onOpenTask }: { project: Project; open: boolean; onClose: () => void; onOpenTask: (id: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState<JiraStatus | null>(null);
  const [issues, setIssues] = useState<JiraIssue[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<JiraDialogFilters>(EMPTY_FILTERS);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [ready, setReady] = useState(false);
  const [comment, setComment] = useState(false);
  const [transition, setTransition] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const patch = (changes: Partial<JiraDialogFilters>) => setFilters((f) => ({ ...f, ...changes }));
  const load = async (f: JiraDialogFilters, cursor: string | null) => {
    const id = ++request.current;
    setLoading(true); setError(null);
    if (!cursor) setIssues(null);
    try {
      const { jql: _jql, unimported: _u, ...query } = f;
      const page = await fetchJiraIssues(project.id, query, f.jql, cursor);
      if (id !== request.current) return;
      setIssues((prev) => (cursor && prev ? [...prev, ...page.issues] : page.issues));
      setNext(page.next);
    } catch (e) { if (id === request.current) setError(e instanceof Error ? e.message : String(e)); }
    finally { if (id === request.current) setLoading(false); }
  };
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal(); setPicked(new Set());
      void fetchJiraStatus(project.id).then((s) => { setStatus(s); if (s.connected) void load(filters, null); }, (e) => setError(e instanceof Error ? e.message : String(e)));
    }
    if (!open && el.open) el.close();
  }, [open]);
  useEffect(() => {
    if (!open || !status?.connected) return;
    const t = setTimeout(() => void load(filters, null), 400);
    return () => clearTimeout(t);
  }, [filters.jql, filters.project, filters.type, filters.status_category, filters.assignee, filters.sprint, filters.labels?.join(","), filters.text]);
  const shown = visibleIssues(issues ?? [], filters.unimported);
  const selectable = shown.filter((i) => !i.task_id);
  const allPicked = selectable.length > 0 && selectable.every((i) => picked.has(i.key));
  const toggleAll = () => setPicked((p) => {
    const nextSet = new Set(p);
    if (allPicked) selectable.forEach((i) => nextSet.delete(i.key)); else selectable.forEach((i) => nextSet.add(i.key));
    return nextSet;
  });
  const toggle = (k: string) => setPicked((p) => { const s = new Set(p); if (s.has(k)) s.delete(k); else s.add(k); return s; });
  const types = distinct((issues ?? []).map((i) => i.type));
  const labels = distinct((issues ?? []).flatMap((i) => i.labels));
  const submit = async () => {
    const keys = [...picked].filter((k) => issues?.some((i) => i.key === k && !i.task_id));
    if (!keys.length || busy) return;
    setBusy(true); setError(null);
    try {
      const r = await importJiraIssues(project.id, { keys, status: ready ? "todo" : "backlog", comment, ...(comment && transition.trim() ? { transition: transition.trim() } : {}) });
      showToast({ text: `Imported ${r.created.length} Jira issue${r.created.length === 1 ? "" : "s"}${r.skipped.length ? `, ${r.skipped.length} already imported` : ""}` });
      onClose();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return <dialog className="composer import-issues import-jira" ref={dialog} aria-labelledby="import-jira-heading" onCancel={(e) => { if (busy) e.preventDefault(); }} onClose={onClose}>
    <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <strong id="import-jira-heading"><JiraIcon /> Import from Jira{status?.site_name && <small> · {status.site_name}</small>}</strong>
      {status && !status.connected && <div role="alert">Jira is not connected for {project.name}. Connect it under project settings in the New task dialog.</div>}
      {status?.connected && <>
        <div className="issue-filters">
          <input className="input jql" placeholder="JQL, e.g. project = APP AND sprint in openSprints()" aria-label="JQL" value={filters.jql} onChange={(e) => patch({ jql: e.target.value })} />
          <input className="input" type="search" placeholder="Search text" aria-label="Search text" value={filters.text} onChange={(e) => patch({ text: e.target.value })} />
          <input className="input" placeholder="Project key" aria-label="Jira project" value={filters.project} onChange={(e) => patch({ project: e.target.value })} />
          <input className="input" list="jira-types" placeholder="Issue type" aria-label="Issue type" value={filters.type} onChange={(e) => patch({ type: e.target.value })} />
          <datalist id="jira-types">{types.map((t) => <option key={t} value={t} />)}</datalist>
          <select className="input" aria-label="Status category" value={filters.status_category ?? ""} onChange={(e) => patch({ status_category: (e.target.value || undefined) as JiraFilters["status_category"] })}>
            <option value="">Any status</option>{Object.entries(CATEGORY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select className="input" aria-label="Assignee" value={["", "me", "none"].includes(filters.assignee ?? "") ? filters.assignee : "other"} onChange={(e) => patch({ assignee: e.target.value === "other" ? " " : e.target.value })}>
            <option value="">Any assignee</option><option value="me">Assigned to me</option><option value="none">Unassigned</option><option value="other">Someone…</option>
          </select>
          {!["", "me", "none"].includes(filters.assignee ?? "") && <input className="input" placeholder="Assignee name or account id" aria-label="Assignee name" value={filters.assignee?.trim()} onChange={(e) => patch({ assignee: e.target.value || " " })} />}
          <select className="input" aria-label="Sprint" value={["", "open", "future", "none"].includes(filters.sprint ?? "") ? filters.sprint : "other"} onChange={(e) => patch({ sprint: e.target.value === "other" ? " " : e.target.value })}>
            <option value="">Any sprint</option><option value="open">Open sprints</option><option value="future">Future sprints</option><option value="none">No sprint</option><option value="other">Named sprint…</option>
          </select>
          {!["", "open", "future", "none"].includes(filters.sprint ?? "") && <input className="input" placeholder="Sprint name" aria-label="Sprint name" value={filters.sprint?.trim()} onChange={(e) => patch({ sprint: e.target.value || " " })} />}
          <select className="input" aria-label="Label" value="" onChange={(e) => { const l = e.target.value; if (l) patch({ labels: filters.labels!.includes(l) ? filters.labels : [...filters.labels!, l] }); }}>
            <option value="">Label…</option>{labels.filter((l) => !filters.labels!.includes(l)).map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
          <label className="issue-toggle"><input type="checkbox" checked={filters.unimported} onChange={(e) => patch({ unimported: e.target.checked })} /> Not yet imported</label>
          <button type="button" className="quiet icon-btn" aria-label="Reload issues" disabled={loading} onClick={() => void load(filters, null)}><RefreshCw /></button>
        </div>
        {filters.labels!.length > 0 && <div className="issue-chips">{filters.labels!.map((l) => <button type="button" key={l} className="badge accent" aria-label={`Remove label filter ${l}`}
          onClick={() => patch({ labels: filters.labels!.filter((x) => x !== l) })}>{l} ×</button>)}</div>}
      </>}
      {error && <div role="alert">{error}</div>}
      {!error && status === null && <small>Checking the Jira connection…</small>}
      {!error && status?.connected && issues === null && <small>Loading issues from Jira…</small>}
      {issues && <>
        <label className="issue-select-all">
          <input type="checkbox" checked={allPicked} disabled={!selectable.length} onChange={toggleAll} aria-label="Select all shown issues" />
          {shown.length} shown · {picked.size} selected
        </label>
        {shown.length === 0 ? <div>No issues match.</div> : <ul className="issue-list">
          {shown.map((i) => <Row key={i.key} issue={i} checked={picked.has(i.key)} onToggle={() => toggle(i.key)} onOpenTask={onOpenTask} />)}
          {next && <li className="jira-more"><button type="button" className="quiet" disabled={loading} onClick={() => void load(filters, next)}>{loading ? "Loading…" : "Load more"}</button></li>}
        </ul>}
      </>}
      <div className="composer-options">
        <label className="issue-toggle" title="Todo cards without a person assigned start an agent automatically when a slot is free">
          <input type="checkbox" checked={ready} disabled={busy} onChange={(e) => setReady(e.target.checked)} /> Ready for pickup
        </label>
        <label className="issue-toggle" title="When the task reaches done, post a comment on the Jira issue with the PR link">
          <input type="checkbox" checked={comment} disabled={busy} onChange={(e) => setComment(e.target.checked)} /> Comment on issue when done
        </label>
        {comment && <input className="input" aria-label="Transition to" placeholder="Then move to status… (optional)" value={transition} disabled={busy} onChange={(e) => setTransition(e.target.value)} />}
      </div>
      <div className="composer-options">
        <small>{ready ? "Goes to Todo; agents start when a slot is free" : "Goes to Backlog, unassigned"}</small>
        <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="primary" disabled={busy || picked.size === 0}>{busy ? "Importing…" : `Import ${picked.size || ""}`.trim()}</button>
      </div>
    </form>
  </dialog>;
}
