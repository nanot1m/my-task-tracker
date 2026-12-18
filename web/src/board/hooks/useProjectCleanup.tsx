import { useRef, useState } from "react";
import { fetchCleanup, runCleanup } from "../../api/projects";
import { fmtSize } from "../../format";
import type { Project } from "../../Sidebar";
import type { CleanupItem, SweepResult } from "../../types";

export function useProjectCleanup(project: Project | undefined) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<CleanupItem[] | null>(null);
  const [result, setResult] = useState<SweepResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = async () => {
    if (!project) return;
    setItems(null); setResult(null); setError(null);
    dialog.current?.showModal();
    const r = await fetchCleanup(project.id);
    const body = await r.json().catch(() => ({})) as CleanupItem[] | { error?: string };
    if (!r.ok || !Array.isArray(body)) return setError((body as { error?: string }).error ?? "Could not load the preview.");
    setItems(body);
  };
  const run = async () => {
    setBusy(true);
    const r = await runCleanup(project!.id);
    const body = await r.json().catch(() => ({})) as SweepResult & { error?: string };
    setBusy(false);
    if (!r.ok) return setError(body.error ?? "Cleanup failed.");
    setResult(body);
  };
  const total = items?.reduce((n, i) => n + (i.size ?? 0), 0) ?? 0;
  const element = project && <dialog className="composer cleanup" ref={dialog} aria-labelledby="cleanup-heading" onCancel={e => { if (busy) e.preventDefault(); }}>
      <form onSubmit={e => { e.preventDefault(); if (!busy) void run(); }}>
        <strong id="cleanup-heading">Clean up {project.name}</strong>
        {error && <div role="alert">{error}</div>}
        {!error && items === null && <small>Looking for leftovers…</small>}
        {result ? <>
          <div>{result.summary}</div>
          {result.patches.length > 0 && <ul className="cleanup-list">{result.patches.map(p => <li key={p}>Uncommitted changes saved to <code>{p}</code></li>)}</ul>}
          {result.errors.length > 0 && <ul className="cleanup-list" role="alert">{result.errors.map(e => <li key={e}>{e}</li>)}</ul>}
        </> : items && (items.length === 0 ? <div>Nothing to clean up.</div> : <>
          <ul className="cleanup-list">
            {items.map(i => <li key={`${i.kind}:${i.name}`}>
              <span className="badge">{i.kind}</span> <code>{i.name}</code>{i.size !== null && <> · {fmtSize(i.size)}</>}
              <small>{i.reason}{i.task_id ? ` · #${i.task_id}` : ""}</small>
            </li>)}
          </ul>
          <small>{items.length} item{items.length === 1 ? "" : "s"}{total ? ` · ${fmtSize(total)} on disk` : ""} · Uncommitted changes are saved as patch files first. The main checkout is never touched.</small>
        </>)}
        <div className="composer-options">
          <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>{result || items?.length === 0 ? "Close" : "Cancel"}</button>
          {!result && items && items.length > 0 && <button className="danger" disabled={busy}>{busy ? "Cleaning…" : `Remove ${items.length} item${items.length === 1 ? "" : "s"}`}</button>}
        </div>
      </form>
    </dialog>;
  return { open: () => void open(), dialog: element };
}
