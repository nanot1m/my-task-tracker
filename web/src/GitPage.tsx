import { useCallback, useEffect, useState } from "react";
import type { Project } from "./Sidebar";
import { EmptyState, ErrorBanner, SkeletonLines } from "./ui";

interface GitFile { status: string; path: string }
interface GitCommit { hash: string; short: string; author: string; date: string; message: string; branches: string[] }
interface GitInfo { branch: string; upstream: string | null; ahead: number; behind: number; files: GitFile[]; commits: GitCommit[] }

const STATUS: Record<string, string> = { M: "modified", A: "added", D: "deleted", R: "renamed", C: "copied", U: "conflict", "?": "untracked" };
const label = (s: string) => STATUS[s.replace(/\./g, "")[0] ?? ""] ?? s;

export function GitPage({ project, onBack }: { project: Project; onBack: () => void }) {
  const [info, setInfo] = useState<GitInfo | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const r = await fetch(`/api/projects/${project.id}/git`);
      const body = await r.json().catch(() => ({ error: r.statusText }));
      if (r.ok) setInfo(body); else setError(body.error);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setLoading(false);
  }, [project.id]);
  useEffect(() => { load(); }, [load]);

  return (
    <main className="git">
      <div className="git-head">
        <button className="quiet" onClick={onBack}>← Board</button>
        <h2>{project.name}</h2>
        <span className="path" title={project.path}>{project.path}</span>
        <button onClick={load} disabled={loading}>{loading ? "Refreshing…" : "Refresh"}</button>
      </div>
      {error && <ErrorBanner onRetry={load}>{error}</ErrorBanner>}
      {!info && !error && loading && (
        <>
          <section aria-busy><h3>Status</h3><SkeletonLines n={2} /></section>
          <section aria-busy><h3>History</h3><SkeletonLines n={5} /></section>
        </>
      )}
      {info && (
        <>
          <section>
            <h3>Status</h3>
            <div className="git-branch">
              <span className="ref">{info.branch}</span>
              {info.upstream && <span className="muted">tracking {info.upstream}</span>}
              {info.ahead > 0 && <span className="pill ok">↑{info.ahead} ahead</span>}
              {info.behind > 0 && <span className="pill warn">↓{info.behind} behind</span>}
            </div>
            {info.files.length === 0 ? <EmptyState compact icon="✓" title="Working tree clean" /> : (
              <table>
                <tbody>
                  {info.files.map((f) => (
                    <tr key={f.path}><td className={`st st-${f.status.replace(/\./g, "")[0]}`}>{label(f.status)}</td><td className="mono">{f.path}</td></tr>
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
                  {info.commits.map((c) => (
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
          </section>
        </>
      )}
    </main>
  );
}
