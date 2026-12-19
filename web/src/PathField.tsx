import { FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { gitInitPath, inspectPath, type PathInspection } from "./api/folders";
import { FolderPicker } from "./FolderPicker";

export const canInit = (info: PathInspection | null) => !!info && info.exists && info.directory && !info.git && !/inside the repository/.test(info.error ?? "");

export function usePathInspection(path: string) {
  const [info, setInfo] = useState<PathInspection | null>(null);
  useEffect(() => {
    if (!path.trim()) { setInfo(null); return; }
    let stale = false;
    const timer = setTimeout(() => inspectPath(path).then((i) => { if (!stale) setInfo(i); }, () => { if (!stale) setInfo(null); }), 250);
    return () => { stale = true; clearTimeout(timer); };
  }, [path]);
  return [info, setInfo] as const;
}

export function PathField({ value, onChange, info, setInfo, placeholder = "/absolute/path/to/repo", autoFocus, onBlur, onKeyDown }: {
  value: string; onChange: (path: string) => void; info: PathInspection | null; setInfo: (i: PathInspection) => void;
  placeholder?: string; autoFocus?: boolean; onBlur?: () => void; onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}) {
  const [browsing, setBrowsing] = useState(false);
  const [initError, setInitError] = useState("");
  const browse = async () => {
    if (window.desktop?.pickFolder) {
      const picked = await window.desktop.pickFolder(value.trim() || undefined).catch(() => null);
      if (picked) onChange(picked);
      return;
    }
    setBrowsing(true);
  };
  const init = () => gitInitPath(value).then((i) => { setInfo(i); setInitError(""); }, (e: Error) => setInitError(e.message));
  const stale = info !== null && info.path !== value.trim() && info.path !== value.trim().replace(/\/+$/, "");
  const shown = stale ? null : info;
  return (
    <div className="path-field">
      <div className="row">
        <input className="input" value={value} autoFocus={autoFocus} placeholder={placeholder} aria-label="Repository path" aria-invalid={shown?.error ? true : undefined}
          onChange={(e) => onChange(e.target.value)} onBlur={onBlur} onKeyDown={onKeyDown} />
        <button type="button" onClick={browse} title="Choose a folder"><FolderOpen /> Browse…</button>
      </div>
      {shown?.error && (
        <div role="alert">
          {shown.error}
          {canInit(shown) && <button type="button" className="quiet" onClick={init}>Run git init</button>}
          {initError && <span>{initError}</span>}
        </div>
      )}
      {shown && !shown.error && (
        <div className="path-info" aria-live="polite">
          <span className="badge ok">git repository</span>
          <span>branch <code>{shown.branch ?? "none yet"}</code></span>
          <span>remote <code title={shown.remote ?? ""}>{shown.remote ?? "none"}</code></span>
        </div>
      )}
      {browsing && <FolderPicker initial={value.trim() || undefined} onPick={(p) => { onChange(p); setBrowsing(false); }} onClose={() => setBrowsing(false)} />}
    </div>
  );
}
