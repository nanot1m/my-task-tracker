import { CloudDownload, FolderOpen, Lock, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { checkDestination, fetchGhStatus, fetchRepos, importProject, type Destination, type GhRepo, type GhStatus, type ImportEvent } from "./api/github";
import { FolderPicker } from "./FolderPicker";
import type { Project } from "./Sidebar";
import { ErrorBanner, SkeletonLines } from "./ui";
import "./GitHubImport.css";

interface Props { onImported: (p: Project) => void; onRegisterExisting: (path: string) => void; onCancel?: () => void }

const repoName = (repo: string) => repo.trim().replace(/\/+$/, "").replace(/\.git$/, "").split(/[/:]/).pop() ?? "";

export function GitHubImport({ onImported, onRegisterExisting, onCancel }: Props) {
  const [status, setStatus] = useState<GhStatus | null>(null);
  const [repo, setRepo] = useState("");
  const [dir, setDir] = useState("");
  const [name, setName] = useState("");
  const [install, setInstall] = useState(false);
  const [dest, setDest] = useState<Destination | null>(null);
  const [picking, setPicking] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<{ message: string; fix?: string } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const logEl = useRef<HTMLPreElement>(null);

  useEffect(() => { fetchGhStatus().then(setStatus, (e: Error) => setStatus({ ok: false, installed: false, loggedIn: false, user: null, protocol: "https", fix: e.message })); }, []);
  useEffect(() => {
    let stale = false;
    const timer = setTimeout(() => checkDestination(repo, dir).then((d) => { if (!stale) setDest(d); }, () => { if (!stale) setDest(null); }), 200);
    return () => { stale = true; clearTimeout(timer); };
  }, [repo, dir]);
  useEffect(() => { logEl.current?.scrollTo?.({ top: logEl.current.scrollHeight }); }, [log]);
  useEffect(() => () => abort.current?.abort(), []);

  const effectiveDir = dir || dest?.dir || "";
  const projectName = name.trim() || repoName(repo);
  const existing = dest?.exists && dest.inspection && !dest.inspection.registered && dest.inspection.git ? dest.path : null;
  const blocked = !repo.trim() || !!dest?.error || !status?.ok;

  const start = async (e: React.FormEvent) => {
    e.preventDefault();
    setFailure(null); setLog([]); setRunning(true);
    abort.current = new AbortController();
    let imported: Project | null = null;
    const onEvent = (ev: ImportEvent) => {
      if (ev.type === "status") setLog((l) => [...l, ev.message]);
      else if (ev.type === "output") setLog((l) => [...l, ev.line]);
      else if (ev.type === "done") setLog((l) => [...l, `cloned · branch ${ev.branch ?? "?"}${ev.manager ? ` · ${ev.manager}` : ""}`]);
      else if (ev.type === "registered") imported = ev.project;
      else if (ev.type === "install") setLog((l) => [...l, ev.result.ok ? `installed with ${ev.result.command} in ${ev.result.seconds}s` : `install failed: ${ev.result.detail}`]);
      else if (ev.type === "error") setFailure({ message: ev.message, fix: ev.fix });
    };
    try { await importProject({ repo, dir: effectiveDir, name: projectName, install }, onEvent, abort.current.signal); }
    catch (err) { if (!abort.current.signal.aborted) setFailure({ message: err instanceof Error ? err.message : String(err) }); }
    setRunning(false);
    if (imported) onImported(imported);
  };

  return (
    <form className="gh-import" onSubmit={start} aria-label="Import from GitHub">
      {status && !status.ok && (
        <div className="gh-fix" role="alert">
          {status.installed ? "GitHub CLI is not logged in." : "GitHub CLI is not installed."}
          {status.fix && <code>{status.fix}</code>}
          <button type="button" className="quiet" onClick={() => fetchGhStatus().then(setStatus)}>Check again</button>
        </div>
      )}
      <div className="row">
        <input className="input" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/name or https://github.com/owner/name" aria-label="Repository" autoFocus disabled={running} />
        <button type="button" onClick={() => setPicking(true)} disabled={!status?.ok || running} title="Pick one of your repositories"><CloudDownload /> Pick…</button>
      </div>
      <div className="row">
        <input className="input" value={dir} onChange={(e) => setDir(e.target.value)} placeholder={dest?.dir || "Destination folder"} aria-label="Destination folder" disabled={running} />
        <button type="button" onClick={() => setBrowsing(true)} disabled={running} title="Choose the destination folder"><FolderOpen /> Browse…</button>
      </div>
      <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={projectName || "Name"} aria-label="Project name" disabled={running} />
      {dest && repo.trim() && !dest.error && <small className="gh-dest">clone into <code>{dest.path}</code>{status?.ok && ` over ${status.protocol}`}</small>}
      {dest?.error && (
        <div role="alert" className="gh-dest-error">
          {dest.error}
          {existing && <button type="button" className="quiet" onClick={() => onRegisterExisting(existing)}>Register it instead</button>}
        </div>
      )}
      <label className="gh-install"><input type="checkbox" checked={install} onChange={(e) => setInstall(e.target.checked)} disabled={running} /> Install dependencies after cloning</label>
      {log.length > 0 && <pre ref={logEl} className="gh-log" aria-live="polite" aria-label="Clone progress">{log.join("\n")}</pre>}
      {failure && <ErrorBanner onDismiss={() => setFailure(null)}><span className="gh-failure">{failure.message}{failure.fix && <code>{failure.fix}</code>}</span></ErrorBanner>}
      <div className="row">
        {running
          ? <button type="button" onClick={() => abort.current?.abort()}>Cancel clone</button>
          : <button className="primary" type="submit" disabled={blocked}>Import</button>}
        {onCancel && !running && <button type="button" className="quiet" onClick={onCancel}>Cancel</button>}
      </div>
      {picking && <RepoPicker onPick={(r) => { setRepo(r.nameWithOwner); setPicking(false); }} onClose={() => setPicking(false)} />}
      {browsing && <FolderPicker mode="folder" initial={effectiveDir || undefined} onPick={(p) => { setDir(p); setBrowsing(false); }} onClose={() => setBrowsing(false)} />}
    </form>
  );
}

function RepoPicker({ onPick, onClose }: { onPick: (r: GhRepo) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [repos, setRepos] = useState<GhRepo[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [owner, setOwner] = useState("");
  useEffect(() => { const d = dialog.current; if (d && !d.open) d.showModal(); }, []);
  useEffect(() => { fetchRepos().then(setRepos, (e: Error) => setError(e.message)); }, []);
  const owners = [...new Set((repos ?? []).map((r) => r.owner))].sort((a, b) => a.localeCompare(b));
  const q = query.trim().toLowerCase();
  const shown = (repos ?? []).filter((r) => (!owner || r.owner === owner) && (!q || r.nameWithOwner.toLowerCase().includes(q) || (r.description ?? "").toLowerCase().includes(q)));
  return (
    <dialog ref={dialog} className="composer repo-picker" onClose={onClose} onCancel={onClose} aria-label="Pick a repository">
      <header><h2>Your repositories</h2></header>
      <div className="repo-tools">
        <label className="repo-search"><Search aria-hidden /><input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search repositories" aria-label="Search repositories" autoFocus /></label>
        <select className="input" value={owner} onChange={(e) => setOwner(e.target.value)} aria-label="Owner">
          <option value="">All owners</option>
          {owners.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      </div>
      {error && <ErrorBanner onDismiss={() => setError("")}>{error}</ErrorBanner>}
      <ul className="repo-list" role="listbox" aria-label="Repositories" aria-busy={!repos && !error}>
        {!repos && !error && <li><SkeletonLines n={5} /></li>}
        {shown.map((r) => (
          <li key={r.nameWithOwner} role="option" aria-selected={false}>
            <button type="button" className="repo-entry" onClick={() => onPick(r)} title={r.nameWithOwner}>
              <span className="name">{r.nameWithOwner}</span>
              {r.private && <span className="badge"><Lock aria-hidden /> private</span>}
              {r.fork && <span className="badge">fork</span>}
              {r.description && <span className="desc">{r.description}</span>}
            </button>
          </li>
        ))}
        {repos && shown.length === 0 && <li className="repo-empty">No matching repositories</li>}
      </ul>
      <footer><button type="button" onClick={onClose}>Cancel</button></footer>
    </dialog>
  );
}
