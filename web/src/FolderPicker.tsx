import { ChevronRight, Eye, EyeOff, Folder, FolderGit2, GitBranch, HardDrive, History, House, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fetchFolders, gitInitPath, type FolderEntry, type FolderListing, type FolderShortcut } from "./api/folders";
import { ErrorBanner, SkeletonLines } from "./ui";
import "./FolderPicker.css";

const SHORTCUT_ICON = { home: House, folder: Folder, recent: History, volume: HardDrive } as const;

export function FolderPicker({ initial, onPick, onClose, mode = "repo" }: { initial?: string; onPick: (path: string) => void; onClose: () => void; mode?: "repo" | "folder" }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [path, setPath] = useState<string | null>(initial || null);
  const [hidden, setHidden] = useState(false);
  const [query, setQuery] = useState("");
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [cursor, setCursor] = useState(-1);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [initializing, setInitializing] = useState(false);

  useEffect(() => { const d = dialog.current; if (d && !d.open) d.showModal(); }, []);
  useEffect(() => {
    let stale = false;
    setLoading(true);
    const timer = setTimeout(() => {
      fetchFolders(path, { hidden, query }).then(
        (l) => { if (stale) return; setListing(l); setCursor(-1); setError(""); setLoading(false); },
        (e: Error) => { if (stale) return; setError(e.message); setLoading(false); if (path && !listing) setPath(null); },
      );
    }, query ? 150 : 0);
    return () => { stale = true; clearTimeout(timer); };
  }, [path, hidden, query]);
  useEffect(() => { list.current?.querySelector<HTMLElement>(".folder-entry.on")?.scrollIntoView?.({ block: "nearest" }); }, [cursor]);

  const go = (next: string) => { setQuery(""); setPath(next); };
  const entries = listing?.entries ?? [];
  const current = listing?.path ?? path ?? "";
  const selected: { path: string; git: boolean; registered: boolean } | null = cursor >= 0 && entries[cursor] ? entries[cursor] : listing ? { path: listing.path, git: listing.git, registered: listing.registered } : null;
  const choosable = !!selected && (mode === "folder" || (selected.git && !selected.registered));

  const init = () => {
    if (!selected) return;
    setInitializing(true);
    gitInitPath(selected.path).then(() => onPick(selected.path), (e: Error) => { setError(e.message); setInitializing(false); });
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setCursor((c) => Math.min(entries.length - 1, c + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setCursor((c) => Math.max(-1, c - 1)); }
    else if (e.key === "Enter" && cursor >= 0 && entries[cursor]) { e.preventDefault(); go(entries[cursor].path); }
    else if (e.key === "Backspace" && !(e.target as HTMLInputElement).value && listing?.parent) { e.preventDefault(); go(listing.parent); }
  };
  const within = (s: FolderShortcut) => current === s.path || current.startsWith(`${s.path}/`);
  const active = listing?.shortcuts.filter(within).sort((a, b) => b.path.length - a.path.length)[0];

  return (
    <dialog ref={dialog} className="composer folder-picker" onClose={onClose} onCancel={onClose} aria-label="Choose a folder" onKeyDown={onKeyDown}>
      <header><h2>{mode === "folder" ? "Clone into" : "Choose a folder"}</h2></header>
      <div className="folder-body">
        <ul className="folder-shortcuts" aria-label="Places">
          {listing?.shortcuts.map((s) => { const Icon = SHORTCUT_ICON[s.kind]; return (
            <li key={s.path}><button type="button" className={active?.path === s.path ? "on" : ""} title={s.path} onClick={() => go(s.path)}><Icon aria-hidden /><span>{s.name}</span></button></li>
          ); })}
        </ul>
        <div className="folder-main">
          <nav className="folder-crumbs" aria-label="Breadcrumbs">
            <ol>
              {listing?.crumbs.map((c, i) => (
                <li key={c.path}>
                  {i > 0 && <ChevronRight aria-hidden />}
                  <button type="button" className="quiet" onClick={() => go(c.path)} aria-current={i === listing.crumbs.length - 1 ? "location" : undefined}>{c.name}</button>
                </li>
              ))}
            </ol>
          </nav>
          <div className="folder-tools">
            <label className="folder-search"><Search aria-hidden /><input className="input" value={query} placeholder="Filter folders" aria-label="Filter folders" autoFocus onChange={(e) => { setQuery(e.target.value); setCursor(-1); }} /></label>
            <button type="button" className={`quiet toggle ${hidden ? "on" : ""}`} aria-pressed={hidden} aria-label="Show hidden folders" title={hidden ? "Hide hidden folders" : "Show hidden folders"} onClick={() => setHidden((h) => !h)}>{hidden ? <Eye /> : <EyeOff />}</button>
          </div>
          {error && <ErrorBanner onDismiss={() => setError("")}>{error}</ErrorBanner>}
          <ul ref={list} className="folder-list" aria-busy={loading} role="listbox" aria-label="Folders">
            {!listing && loading && <li><SkeletonLines n={4} /></li>}
            {entries.map((e, i) => <Row key={e.path} entry={e} on={i === cursor} onHover={() => setCursor(i)} onOpen={() => go(e.path)} />)}
            {listing && entries.length === 0 && <li className="folder-empty">{query ? "No matching folders" : "No subfolders"}</li>}
          </ul>
        </div>
      </div>
      <footer>
        <div className="folder-selected">
          <code title={selected?.path ?? current}>{selected?.path ?? current}</code>
          {selected && mode === "repo" && <small className={selected.registered ? "danger" : undefined}>{selected.registered ? "Already added as a project" : selected.git ? "Git repository" : "Not a git repository"}</small>}
        </div>
        <button type="button" onClick={onClose}>Cancel</button>
        {selected && !selected.git && mode === "repo" && <button type="button" disabled={initializing} onClick={init}>Init git & choose</button>}
        <button type="button" className="primary" disabled={!choosable} onClick={() => selected && onPick(selected.path)}>Choose</button>
      </footer>
    </dialog>
  );
}

function Row({ entry, on, onHover, onOpen }: { entry: FolderEntry; on: boolean; onHover: () => void; onOpen: () => void }) {
  return (
    <li role="option" aria-selected={on}>
      <button type="button" className={`folder-entry ${on ? "on" : ""}`} tabIndex={-1} onMouseEnter={onHover} onClick={onHover} onDoubleClick={onOpen} title={entry.path}>
        {entry.git ? <FolderGit2 aria-hidden /> : <Folder aria-hidden />}
        <span className="name">{entry.name}</span>
        {entry.registered && <span className="badge accent">added</span>}
        {entry.git && <span className="badge ok"><GitBranch aria-hidden /> git</span>}
        <ChevronRight className="open" aria-hidden />
      </button>
    </li>
  );
}
