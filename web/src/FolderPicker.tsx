import { ChevronRight, Eye, EyeOff, Folder, GitBranch, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fetchFolders, type FolderListing } from "./api/folders";
import { ErrorBanner, SkeletonLines } from "./ui";
import "./FolderPicker.css";

export function FolderPicker({ initial, onPick, onClose }: { initial?: string; onPick: (path: string) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [path, setPath] = useState<string | null>(initial || null);
  const [hidden, setHidden] = useState(false);
  const [query, setQuery] = useState("");
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => { const d = dialog.current; if (d && !d.open) d.showModal(); }, []);
  useEffect(() => {
    let stale = false;
    setLoading(true);
    const timer = setTimeout(() => {
      fetchFolders(path, { hidden, query }).then(
        (l) => { if (stale) return; setListing(l); setError(""); setLoading(false); },
        (e: Error) => { if (stale) return; setError(e.message); setLoading(false); if (path && !listing) setPath(null); },
      );
    }, query ? 150 : 0);
    return () => { stale = true; clearTimeout(timer); };
  }, [path, hidden, query]);

  const go = (next: string) => { setQuery(""); setPath(next); };
  const current = listing?.path ?? path ?? "";

  return (
    <dialog ref={dialog} className="composer folder-picker" onClose={onClose} onCancel={onClose} aria-label="Choose a folder">
      <div className="folder-roots" role="tablist">
        {listing?.roots.map((r) => <button key={r.path} type="button" className={`quiet ${current === r.path || current.startsWith(`${r.path}/`) ? "on" : ""}`} onClick={() => go(r.path)}>{r.name}</button>)}
      </div>
      <nav className="folder-crumbs" aria-label="Breadcrumbs">
        {listing?.crumbs.map((c, i) => (
          <span key={c.path}>
            {i > 0 && <ChevronRight aria-hidden />}
            <button type="button" className="quiet" onClick={() => go(c.path)} aria-current={i === listing.crumbs.length - 1 ? "location" : undefined}>{c.name}</button>
          </span>
        ))}
      </nav>
      <div className="folder-tools">
        <label className="folder-search"><Search aria-hidden /><input className="input" value={query} placeholder="Filter folders" aria-label="Filter folders" autoFocus onChange={(e) => setQuery(e.target.value)} /></label>
        <button type="button" className={`quiet toggle ${hidden ? "on" : ""}`} aria-pressed={hidden} onClick={() => setHidden((h) => !h)} title="Show hidden folders">{hidden ? <Eye /> : <EyeOff />} Hidden</button>
      </div>
      {error && <ErrorBanner onDismiss={() => setError("")}>{error}</ErrorBanner>}
      <ul className="folder-list" aria-busy={loading}>
        {!listing && loading && <li><SkeletonLines n={4} /></li>}
        {listing?.entries.map((e) => (
          <li key={e.path}>
            <button type="button" className="folder-entry" onClick={() => go(e.path)} onDoubleClick={() => onPick(e.path)} title={e.path}>
              <Folder aria-hidden /><span className="name">{e.name}</span>
              {e.git && <span className="badge ok folder-git"><GitBranch aria-hidden /> git repository</span>}
            </button>
          </li>
        ))}
        {listing && listing.entries.length === 0 && <li className="folder-empty">{query ? "No matching folders" : "No subfolders"}</li>}
      </ul>
      <div className="composer-options">
        <small className="folder-current" title={current}>{current}</small>
        <button type="button" onClick={onClose}>Cancel</button>
        <button type="button" className="primary" disabled={!listing} onClick={() => onPick(current)}>Choose this folder</button>
      </div>
    </dialog>
  );
}
