import { useEffect, useState } from "react";

type Status = "todo" | "in_progress" | "blocked" | "done" | "cancelled";
interface Task {
  id: string;
  title: string;
  description: string;
  status: Status;
  parent_id: string | null;
  depth: number;
  created_by: string;
  assignee: string | null;
  last_update: string | null;
  updated_at: string;
  artifacts: { label: string | null; url: string }[];
  question: string | null;
}

const COLUMNS: { status: Status; title: string }[] = [
  { status: "todo", title: "Todo" },
  { status: "in_progress", title: "In progress" },
  { status: "blocked", title: "Needs human" },
  { status: "done", title: "Done" },
];

const post = (id: string, action: string, body: object = {}) =>
  fetch(`/api/tasks/${id}/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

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

function Card({ task, parents }: { task: Task; parents: Map<string, Task> }) {
  const [answer, setAnswer] = useState("");
  const parent = task.parent_id ? parents.get(task.parent_id) : null;
  return (
    <div className={`card ${task.status}`}>
      {parent && <div className="parent">{parent.title}</div>}
      <div className="title">{task.title}</div>
      <div className="meta">
        <Actor id={task.assignee} />
        <span className="time">{ago(task.updated_at)}</span>
      </div>
      {task.last_update && task.status !== "blocked" && <div className="update">{task.last_update}</div>}
      {task.artifacts.length > 0 && (
        <div className="artifacts">
          {task.artifacts.map((a) => (
            <a key={a.url} href={a.url} target="_blank" rel="noreferrer">{a.label ?? a.url.replace(/^https?:\/\//, "")}</a>
          ))}
        </div>
      )}
      {task.question && (
        <form className="question" onSubmit={(e) => { e.preventDefault(); if (answer.trim()) { post(task.id, "answer", { message: answer.trim() }); setAnswer(""); } }}>
          <div className="q">❓ {task.question}</div>
          <input value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Answer…" />
        </form>
      )}
      <div className="actions">
        {task.status === "todo" && !task.assignee && <button onClick={() => post(task.id, "claim")}>Take</button>}
        {task.status !== "done" && <button onClick={() => post(task.id, "status", { status: "done" })}>Done</button>}
        {task.status !== "done" && task.status !== "cancelled" && (
          <button className="quiet" onClick={() => post(task.id, "status", { status: "cancelled" })}>Cancel</button>
        )}
      </div>
    </div>
  );
}

export function App() {
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const es = new EventSource("/api/stream");
    es.onmessage = (e) => { setTasks(JSON.parse(e.data)); setConnected(true); };
    es.onerror = () => setConnected(false);
    return () => es.close();
  }, []);

  if (!tasks) return <div className="empty">{connected ? "No tasks" : "Connecting…"}</div>;
  const parents = new Map(tasks.map((t) => [t.id, t]));
  const agents = new Set(tasks.filter((t) => t.status === "in_progress" && t.assignee?.startsWith("agent:")).map((t) => t.assignee));

  return (
    <>
      <header>
        <h1>Tasks</h1>
        <span className="stat">{agents.size} agent{agents.size === 1 ? "" : "s"} working</span>
        <span className={`dot ${connected ? "on" : "off"}`} title={connected ? "live" : "disconnected"} />
      </header>
      <main className="board">
        {COLUMNS.map((col) => {
          const items = tasks.filter((t) => t.status === col.status);
          return (
            <section key={col.status} className="column">
              <h2>{col.title} <span className="count">{items.length}</span></h2>
              {items.map((t) => <Card key={t.id} task={t} parents={parents} />)}
            </section>
          );
        })}
      </main>
    </>
  );
}
