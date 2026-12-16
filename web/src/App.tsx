import { useEffect, useState } from "react";
import { Chat } from "./Chat";
import { Sidebar, type Project } from "./Sidebar";
import { Divider, useLayout } from "./layout";

type Status = "todo" | "in_progress" | "blocked" | "done" | "cancelled";
interface Task {
  id: string;
  title: string;
  description: string;
  status: Status;
  project_id: string | null;
  parent_id: string | null;
  depth: number;
  created_by: string;
  assignee: string | null;
  last_update: string | null;
  updated_at: string;
  artifacts: { label: string | null; url: string }[];
  question: string | null;
  session: { id: string; status: "running" | "paused" | "exited"; exit_code: number | null } | null;
}
interface LogLine { kind: "text" | "tool" | "result" | "stderr"; text: string }

const COLUMNS: { status: Status; title: string }[] = [
  { status: "todo", title: "Todo" },
  { status: "in_progress", title: "In progress" },
  { status: "blocked", title: "Needs human" },
  { status: "done", title: "Done" },
];

const post = async (path: string, body: object = {}) => {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) alert((await r.json().catch(() => ({ error: r.statusText }))).error);
};
const task = (id: string, action: string, body: object = {}) => post(`/api/tasks/${id}/${action}`, body);
const session = (id: string, action: string) => post(`/api/sessions/${id}/${action}`);

const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};

function Actor({ id }: { id: string | null }) {
  if (!id) return <span className="actor unassigned">unassigned</span>;
  const [kind, name] = id.split(":", 2);
  return <span className={`actor ${kind}`}>{kind === "agent" ? "🤖" : "👤"} {name ?? id}</span>;
}

function Log({ id, live }: { id: string; live: boolean }) {
  const [lines, setLines] = useState<LogLine[]>([]);
  useEffect(() => {
    let next = 0;
    let stop = false;
    const tick = async () => {
      const r = await fetch(`/api/sessions/${id}/log?after=${next}`);
      if (!r.ok || stop) return;
      const d = (await r.json()) as { lines: LogLine[]; next: number };
      next = d.next;
      if (d.lines.length) setLines((l) => [...l, ...d.lines].slice(-200));
    };
    tick();
    const h = live ? setInterval(tick, 2000) : undefined;
    return () => { stop = true; if (h) clearInterval(h); };
  }, [id, live]);
  return (
    <pre className="log">{lines.length ? lines.map((l, i) => <div key={i} className={l.kind}>{l.text}</div>) : "no output yet"}</pre>
  );
}

function Card({ task: t, parents, project }: { task: Task; parents: Map<string, Task>; project: Project | undefined }) {
  const [answer, setAnswer] = useState("");
  const [showLog, setShowLog] = useState(false);
  const parent = t.parent_id ? parents.get(t.parent_id) : null;
  const s = t.session;
  const live = s !== null && s.status !== "exited";
  return (
    <div className={`card ${t.status}`}>
      <div className="parent">{[project?.name, parent?.title].filter(Boolean).join(" › ")}</div>
      <div className="title">{t.title}</div>
      <div className="meta">
        <Actor id={t.assignee} />
        {s && <span className={`session ${s.status}`}>{s.status === "exited" ? `exited ${s.exit_code ?? ""}` : s.status}</span>}
        <span className="time">{ago(t.updated_at)}</span>
      </div>
      {t.last_update && t.status !== "blocked" && <div className="update">{t.last_update}</div>}
      {t.artifacts.length > 0 && (
        <div className="artifacts">
          {t.artifacts.map((a) => (
            <a key={a.url} href={a.url} target="_blank" rel="noreferrer">{a.label ?? a.url.replace(/^https?:\/\//, "")}</a>
          ))}
        </div>
      )}
      {t.question && (
        <form className="question" onSubmit={(e) => { e.preventDefault(); if (answer.trim()) { task(t.id, "answer", { message: answer.trim() }); setAnswer(""); } }}>
          <div className="q">❓ {t.question}</div>
          <input value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Answer…" />
        </form>
      )}
      {showLog && s && <Log id={s.id} live={live} />}
      <div className="actions">
        {live && s.status === "running" && <button onClick={() => session(s.id, "pause")}>Pause</button>}
        {live && s.status === "paused" && <button onClick={() => session(s.id, "resume")}>Resume</button>}
        {live && <button className="danger" onClick={() => session(s.id, "stop")}>Stop</button>}
        {!live && t.status !== "done" && t.status !== "cancelled" && (
          <button className="primary" onClick={() => task(t.id, "launch")}>▶ Run agent</button>
        )}
        {s && <button className="quiet" onClick={() => setShowLog((v) => !v)}>{showLog ? "Hide log" : "Log"}</button>}
        {t.status === "todo" && !t.assignee && <button onClick={() => task(t.id, "claim")}>Take</button>}
        {!live && t.assignee && t.status !== "done" && t.status !== "cancelled" && <button className="quiet" onClick={() => task(t.id, "unassign")}>Unassign</button>}
        {t.status !== "done" && t.status !== "cancelled" && <button onClick={() => task(t.id, "status", { status: "done" })}>Done</button>}
        {t.status !== "done" && t.status !== "cancelled" && (
          <button className="quiet" onClick={() => task(t.id, "status", { status: "cancelled" })}>Cancel</button>
        )}
        {(t.status === "done" || t.status === "cancelled") && <button className="quiet" onClick={() => task(t.id, "status", { status: "todo" })}>Reopen</button>}
      </div>
    </div>
  );
}

export function App() {
  const [all, setAll] = useState<Task[] | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [filter, setFilterState] = useState<string>(() => localStorage.getItem("tt.project") ?? "");
  const [quick, setQuick] = useState("");
  const [connected, setConnected] = useState(false);
  const setFilter = (id: string) => { setFilterState(id); localStorage.setItem("tt.project", id); };
  const layout = useLayout();

  const onCreated = (p: Project) => {
    setProjects((ps) => [...ps, p].sort((a, b) => a.name.localeCompare(b.name)));
    setFilter(p.id);
  };

  const quickAdd = async () => {
    const title = quick.trim();
    if (!title) return;
    const r = await fetch("/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title, project: filter || undefined }) });
    if (!r.ok) return alert((await r.json()).error);
    setQuick("");
  };

  useEffect(() => {
    const es = new EventSource("/api/stream");
    es.onmessage = (e) => {
      setAll(JSON.parse(e.data));
      setConnected(true);
      fetch("/api/projects").then((r) => r.json()).then((ps) => { setProjects(ps); setProjectsLoaded(true); });
    };
    es.onerror = () => setConnected(false);
    return () => es.close();
  }, []);

  if (!all) return <div className="empty">{connected ? "No tasks" : "Connecting…"}</div>;
  const parents = new Map(all.map((t) => [t.id, t]));
  const byId = new Map(projects.map((p) => [p.id, p]));
  const active = byId.get(filter);
  const tasks = active ? all.filter((t) => t.project_id === filter) : all;
  const running = all.filter((t) => t.session && t.session.status !== "exited").length;
  const counts = new Map<string, { open: number; running: number }>();
  for (const t of all) {
    const key = t.project_id ?? "";
    const c = counts.get(key) ?? { open: 0, running: 0 };
    if (t.status !== "done" && t.status !== "cancelled") c.open++;
    if (t.session && t.session.status !== "exited") c.running++;
    counts.set(key, c);
  }

  return (
    <>
      <header>
        <button className={`quiet toggle ${layout.hidden.sidebar ? "" : "on"}`} onClick={() => layout.toggle("sidebar")} title="Toggle projects (⌘B)" aria-pressed={!layout.hidden.sidebar}>▤</button>
        <h1>Tasks</h1>
        {active && <span className="path" title={active.path}>{active.name}</span>}
        <form className="quick" onSubmit={(e) => { e.preventDefault(); quickAdd(); }}>
          <input value={quick} onChange={(e) => setQuick(e.target.value)} placeholder={active ? `New task in ${active.name}` : projects.length > 1 ? "Select a project to add tasks" : "New task"} disabled={!active && projects.length > 1} />
        </form>
        <span className="stat">{running} agent{running === 1 ? "" : "s"} running</span>
        {running > 0 && <button className="danger" onClick={() => { if (confirm("Stop all running agents?")) post("/api/sessions/stop-all"); }}>Stop all</button>}
        <span className={`dot ${connected ? "on" : "off"}`} title={connected ? "live" : "disconnected"} />
        <button className={`quiet toggle ${layout.hidden.chat ? "" : "on"}`} onClick={() => layout.toggle("chat")} title="Toggle chat (⌘J)" aria-pressed={!layout.hidden.chat}>▥</button>
      </header>
      <div className={`layout ${layout.overlay ? "overlay" : ""}`} style={{ "--sidebar-w": `${layout.widths.sidebar}px`, "--chat-w": `${layout.widths.chat}px` } as React.CSSProperties}>
      {!layout.hidden.sidebar && (
        <div className="pane sidebar-pane">
          <Sidebar projects={projects} loaded={projectsLoaded} active={active ? filter : ""} counts={counts} onSelect={setFilter} onCreated={onCreated} />
          <Divider panel="sidebar" side="left" width={layout.widths.sidebar} onResize={layout.resize} onReset={layout.reset} />
        </div>
      )}
      <main className="board">
        {COLUMNS.map((col) => {
          const items = tasks.filter((t) => t.status === col.status);
          return (
            <section key={col.status} className={`column ${col.status}`}>
              <h2>{col.title}<span className="count">{items.length}</span></h2>
              <div className="cards">
                {items.map((t) => <Card key={t.id} task={t} parents={parents} project={t.project_id ? byId.get(t.project_id) : undefined} />)}
              </div>
            </section>
          );
        })}
      </main>
      {!layout.hidden.chat && (
        <div className="pane chat-pane">
          <Divider panel="chat" side="right" width={layout.widths.chat} onResize={layout.resize} onReset={layout.reset} />
          <Chat project={active?.name ?? null} />
        </div>
      )}
      {layout.overlay && (!layout.hidden.sidebar || !layout.hidden.chat) && (
        <div className="scrim" onClick={() => { if (!layout.hidden.sidebar) layout.toggle("sidebar"); if (!layout.hidden.chat) layout.toggle("chat"); }} />
      )}
      </div>
    </>
  );
}
