import { Activity, CircleHelp, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { GitHubImport } from "./GitHubImport";
import { PathField, canInit, usePathInspection } from "./PathField";
import { ErrorBanner, Skeleton } from "./ui";
import "./Sidebar.css";

export interface Project { id: string; name: string; path: string; auto_merge: boolean; auto_resolve: boolean; reserve_chat_slot: boolean; auto_update_main: boolean; update_command: string | null; codex_model: string | null; default_workflow_id: string | null }

interface Props {
  projects: Project[];
  loaded: boolean;
  active: string;
  counts: Map<string, { open: number; running: number }>;
  onSelect: (id: string) => void;
  onCreated: (p: Project) => void;
}

const short = (p: string) => p.replace(/^\/Users\/[^/]+/, "~");

export function Sidebar({ projects, loaded, active, counts, onSelect, onCreated }: Props) {
  const [adding, setAdding] = useState(false);
  const [source, setSource] = useState<"folder" | "github">("folder");
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = usePathInspection(path);
  useEffect(() => { if (loaded && projects.length === 0) setAdding(true); }, [loaded, projects.length]);
  useEffect(() => { if (info && !info.error && !name.trim()) setName(info.path.split("/").pop() ?? ""); }, [info]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    let r: Response;
    try {
      r = await fetch("/api/projects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, path }) });
    } catch (e) {
      return setError(e instanceof Error ? e.message : String(e));
    }
    const body = await r.json().catch(() => ({ error: r.statusText }));
    if (!r.ok) return setError(body.error);
    onCreated(body);
    setName(""); setPath(""); setAdding(false);
  };

  const total = [...counts.values()].reduce((a, c) => ({ open: a.open + c.open, running: a.running + c.running }), { open: 0, running: 0 });

  return (
    <nav className="sidebar">
      <div className="side-head">Projects</div>
      <button className={`proj ${active === "" ? "on" : ""}`} onClick={() => onSelect("")}>
        <span className="name">All projects</span>
        <Badge c={total} />
      </button>
      {!loaded && Array.from({ length: 3 }, (_, i) => <div key={i} className="proj" aria-hidden><Skeleton w={`${[60, 45, 70][i]}%`} h={12} /><Skeleton w="80%" h={10} className="sub" /></div>)}
      {projects.map((p) => (
        <button key={p.id} className={`proj ${active === p.id ? "on" : ""}`} onClick={() => onSelect(p.id)} title={p.path}>
          <span className="name">{p.name}</span>
          <Badge c={counts.get(p.id)} />
          <span className="sub">{short(p.path)}</span>
        </button>
      ))}
      {adding ? (
        <div className="add-proj">
          <div className="tabs" role="tablist" aria-label="Project source">
            <button type="button" role="tab" className={`quiet ${source === "folder" ? "on" : ""}`} aria-selected={source === "folder"} onClick={() => setSource("folder")}>Local folder</button>
            <button type="button" role="tab" className={`quiet ${source === "github" ? "on" : ""}`} aria-selected={source === "github"} onClick={() => setSource("github")}>Import from GitHub</button>
          </div>
          {source === "github" ? (
            <GitHubImport onImported={(p) => { onCreated(p); setAdding(false); setSource("folder"); }} onRegisterExisting={(p) => { setPath(p); setSource("folder"); }}
              onCancel={projects.length > 0 ? () => { setAdding(false); setSource("folder"); } : undefined} />
          ) : (
            <form onSubmit={submit}>
              <PathField autoFocus value={path} onChange={setPath} info={info} setInfo={setInfo} />
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" aria-label="Project name" />
              {error && <ErrorBanner onDismiss={() => setError("")}>{error}</ErrorBanner>}
              <div className="row">
                <button className="primary" type="submit" disabled={!name.trim() || !path.trim() || !!info?.error || canInit(info)}>Create</button>
                {projects.length > 0 && <button type="button" className="quiet" onClick={() => { setAdding(false); setError(""); }}>Cancel</button>}
              </div>
            </form>
          )}
        </div>
      ) : (
        <button className="quiet add" onClick={() => setAdding(true)}><Plus /> New project</button>
      )}
      <a className="side-help" href="https://nanot1m.github.io/my-task-tracker/" target="_blank" rel="noreferrer"><CircleHelp /> About Task Tracker</a>
    </nav>
  );
}

function Badge({ c }: { c: { open: number; running: number } | undefined }) {
  if (!c || (c.open === 0 && c.running === 0)) return null;
  return <span className="badge">{c.running > 0 && <span className="run"><Activity />{c.running} </span>}{c.open}</span>;
}
