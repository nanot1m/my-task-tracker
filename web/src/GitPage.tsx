import { ArrowDown, ArrowLeft, ArrowUp, Check, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Project } from "./Sidebar";
import { EmptyState, ErrorBanner, SkeletonLines } from "./ui";

interface GitFile { status: string; path: string }
interface GitCommit { hash: string; short: string; author: string; date: string; message: string; branches: string[] }
interface GitInfo { branch: string; upstream: string | null; ahead: number; behind: number; files: GitFile[]; commits: GitCommit[]; branches: string[]; stashes: number; hasMore: boolean }
interface GitEvent { id: number; actor: string; action: string; body: string; ok: boolean; created_at: string }
type GitAction = "fetch" | "pull" | "checkout" | "branch" | "stash" | "stash-pop" | "discard" | "update-main";

const STATUS: Record<string, string> = { M: "modified", A: "added", D: "deleted", R: "renamed", C: "copied", U: "conflict", "?": "untracked" };
const label = (s: string) => STATUS[s.replace(/\./g, "")[0] ?? ""] ?? s;

interface Cached { info: GitInfo; events: GitEvent[] }
const cacheKey = (id: string) => `tt.git.${id}`;
const readCache = (id: string): Cached | null => {
  try { return JSON.parse(localStorage.getItem(cacheKey(id)) ?? "null") as Cached | null; } catch { return null; }
};
const writeCache = (id: string, c: Cached) => { try { localStorage.setItem(cacheKey(id), JSON.stringify(c)); } catch { /* quota or private mode */ } };

export function GitPage({ project, onBack }: { project: Project; onBack: () => void }) {
  const [cached] = useState(() => readCache(project.id));
  const [info, setInfo] = useState<GitInfo | null>(cached?.info ?? null);
  const [events, setEvents] = useState<GitEvent[]>(cached?.events ?? []);
  const [stale, setStale] = useState(cached !== null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState<GitCommit[]>([]);
  const [hasMore, setHasMore] = useState(cached?.info.hasMore ?? false);
  const [loadingMore, setLoadingMore] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState<GitAction | null>(null);
  const [output, setOutput] = useState<{ action: string; text: string; ok: boolean } | null>(null);
  const [target, setTarget] = useState("");
  const [newBranch, setNewBranch] = useState("");

  const apply = useCallback((next: GitInfo, ev: GitEvent[]) => {
    setInfo(next);
    setEvents(ev);
    setMore([]);
    setHasMore(next.hasMore);
    setStale(false);
    writeCache(project.id, { info: next, events: ev });
  }, [project.id]);

  const load = useCallback(async (refresh = false) => {
    setLoading(true);
    setError("");
    try {
      const [r, re] = await Promise.all([fetch(`/api/projects/${project.id}/git${refresh ? "?refresh" : ""}`), fetch(`/api/projects/${project.id}/git/events`)]);
      const body = await r.json().catch(() => ({ error: r.statusText }));
      const ev: GitEvent[] = re.ok ? await re.json() : [];
      if (r.ok) apply(body, ev); else { setError(body.error); setStale(false); }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStale(false);
    }
    setLoading(false);
  }, [project.id, apply]);
  useEffect(() => { load(); }, [load]);

  const loadMore = useCallback(async () => {
    if (!info || loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const skip = info.commits.length + more.length;
      const r = await fetch(`/api/projects/${project.id}/git/log?skip=${skip}&limit=50`);
      if (r.ok) {
        const page: { commits: GitCommit[]; hasMore: boolean } = await r.json();
        setMore((m) => [...m, ...page.commits]);
        setHasMore(page.hasMore);
      }
    } catch { /* leave the sentinel in place so scrolling retries */ }
    setLoadingMore(false);
  }, [project.id, info, more.length, hasMore, loadingMore]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore) return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) loadMore(); }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, loadMore]);

  const run = async (action: GitAction, input: Record<string, string> = {}) => {
    setBusy(action);
    setOutput(null);
    try {
      const r = await fetch(`/api/projects/${project.id}/git/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
      const body = await r.json().catch(() => ({ error: r.statusText }));
      if (r.ok) {
        apply(body.info, body.events);
        setOutput({ action, text: body.output, ok: body.ok !== false });
      } else {
        setOutput({ action, text: body.error, ok: false });
        await load();
      }
    } catch (e) {
      setOutput({ action, text: e instanceof Error ? e.message : String(e), ok: false });
    }
    setBusy(null);
  };

  const discard = (f: GitFile) => {
    if (confirm(`Discard ${label(f.status)} changes to ${f.path}? This cannot be undone.`)) run("discard", { path: f.path });
  };

  const disabled = busy !== null || (loading && !stale);
  const dirty = info ? info.files.some((f) => f.status !== "??") : false;
  const diverged = info ? info.ahead > 0 && info.behind > 0 : false;
  const pullHint = !info ? "" : !info.upstream ? "No upstream branch" : dirty ? "Working tree has uncommitted changes" : diverged ? "Branch has diverged; fast-forward not possible" : "Fast-forward only";
  const lastUpdate = events.find((e) => e.action === "update-main");
  const updateFailed = lastUpdate && !lastUpdate.ok ? lastUpdate : null;

  return (
    <main className="git">
      <div className="git-head">
        <button className="quiet" onClick={onBack}><ArrowLeft /> Board</button>
        <h2>{project.name}</h2>
        <span className="path" title={project.path}>{project.path}</span>
        <span className="git-head-right">
          {stale && loading && <span className="pill" role="status">Refreshing…</span>}
          <button onClick={() => load(true)} disabled={disabled}>{loading ? "Refreshing…" : "Refresh"}</button>
        </span>
      </div>
      {error && <ErrorBanner onRetry={() => load(true)}>{error}</ErrorBanner>}
      {updateFailed && (
        <div className="error-banner git-update-banner" role="status">
          <span className="error-text">Main branch not updated after merge: {updateFailed.body.split("\n")[0]}</span>
          <button type="button" disabled={disabled} onClick={() => run("update-main")}>{busy === "update-main" ? "Pulling…" : "Pull now"}</button>
        </div>
      )}
      {!info && !error && loading && (
        <>
          <section aria-busy><h3>Status</h3><SkeletonLines n={2} /></section>
          <section aria-busy><h3>History</h3><SkeletonLines n={5} /></section>
        </>
      )}
      {info && (
        <div className={stale ? "git-stale" : ""}>
          <section>
            <h3>Status</h3>
            <div className="git-branch">
              <span className="ref">{info.branch}</span>
              {info.upstream && <span className="muted">tracking {info.upstream}</span>}
              {info.ahead > 0 && <span className="pill ok"><ArrowUp />{info.ahead} ahead</span>}
              {info.behind > 0 && <span className="pill warn"><ArrowDown />{info.behind} behind</span>}
              {info.stashes > 0 && <span className="pill">{info.stashes} stashed</span>}
            </div>
            <div className="git-actions">
              <button disabled={disabled} onClick={() => run("fetch")}>{busy === "fetch" ? "Fetching…" : "Fetch"}</button>
              <button disabled={disabled || !info.upstream || dirty || diverged} title={pullHint} onClick={() => run("pull")}>{busy === "pull" ? "Pulling…" : "Pull"}</button>
              <button disabled={disabled || info.files.length === 0} onClick={() => run("stash")}>{busy === "stash" ? "Stashing…" : "Stash"}</button>
              <button disabled={disabled || info.stashes === 0} onClick={() => run("stash-pop")}>{busy === "stash-pop" ? "Popping…" : "Stash pop"}</button>
              <span className="git-sep" />
              <select value={target} disabled={disabled} onChange={(e) => setTarget(e.target.value)} aria-label="Branch to check out">
                <option value="">Switch to…</option>
                {info.branches.filter((b) => b !== info.branch).map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
              <button disabled={disabled || !target} onClick={() => { run("checkout", { branch: target }); setTarget(""); }}>{busy === "checkout" ? "Switching…" : "Checkout"}</button>
              <form className="git-new-branch" onSubmit={(e) => { e.preventDefault(); if (newBranch.trim()) { run("branch", { branch: newBranch.trim() }); setNewBranch(""); } }}>
                <input value={newBranch} disabled={disabled} onChange={(e) => setNewBranch(e.target.value)} placeholder="new-branch-name" aria-label="New branch name" />
                <button type="submit" disabled={disabled || !newBranch.trim()}>{busy === "branch" ? "Creating…" : "Create branch"}</button>
              </form>
            </div>
            {pullHint && pullHint !== "Fast-forward only" && <div className="muted git-hint">Pull unavailable: {pullHint.toLowerCase()}.</div>}
            {output && (
              <pre className={`git-output ${output.ok ? "" : "fail"}`}>
                <b>{output.action}</b> {output.ok ? "" : "failed: "}{output.text}
              </pre>
            )}
            {info.files.length === 0 ? <EmptyState compact icon={<Check />} title="Working tree clean" /> : (
              <table>
                <tbody>
                  {info.files.map((f) => (
                    <tr key={f.path}>
                      <td className={`st st-${f.status.replace(/\./g, "")[0]}`}>{label(f.status)}</td>
                      <td className="mono">{f.path}</td>
                      <td className="git-row-actions"><button className="quiet danger" disabled={disabled} onClick={() => discard(f)}>Discard</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <section>
            <h3>History</h3>
            {info.commits.length === 0 ? <EmptyState compact title="No commits yet" /> : (
              <table>
                <tbody>
                  {[...info.commits, ...more].map((c) => (
                    <tr key={c.hash}>
                      <td className="mono muted" title={c.hash}>{c.short}</td>
                      <td>
                        {c.branches.map((b) => <span key={b} className={`ref ${b.startsWith("task/") ? "task" : ""}`}>{b}</span>)}
                        {c.message}
                      </td>
                      <td className="muted">{c.author}</td>
                      <td className="muted" title={c.date}>{new Date(c.date).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {hasMore && <div ref={sentinel} className="git-more muted">{loadingMore ? "Loading more…" : <button className="quiet" onClick={loadMore}>Load more</button>}</div>}
          </section>
          {events.length > 0 && (
            <section>
              <h3>Actions</h3>
              <table>
                <tbody>
                  {events.map((e) => (
                    <tr key={e.id}>
                      <td className={`st ${e.ok ? "" : "st-D"}`}>{e.action}{e.ok ? "" : <X aria-label="Failed" />}</td>
                      <td className="mono git-event-body"><pre>{e.body}</pre></td>
                      <td className="muted">{e.actor}</td>
                      <td className="muted" title={e.created_at}>{new Date(e.created_at).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </div>
      )}
    </main>
  );
}
