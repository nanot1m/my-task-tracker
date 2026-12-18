import { Log, type Task as BoardTask } from "./App";
import { attentionReason, waitingReason } from "./activity";
import { Bot } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { TopBar } from "./shell";
import type { Project } from "./Sidebar";
import { EmptyState, ErrorBanner, SkeletonLines } from "./ui";

type SessionStatus = "running" | "paused" | "exited";
type Agent = "claude" | "codex";
const AGENT_NAMES: Record<Agent, string> = { claude: "Claude Code", codex: "Codex" };
interface Node {
  id: string;
  task_id: string;
  parent_id: string | null;
  agent: Agent;
  status: SessionStatus;
  exit_code: number | null;
  started_at: string;
  ended_at: string | null;
}
interface Graph { nodes: Node[]; edges: { from: string; to: string }[] }


const W = 260, H = 58, GX = 36, GY = 28, PAD = 24, GROUP_H = 30, GROUP_GAP = 20;

const colour = (n: Node) => {
  if (n.status === "running") return "var(--ok)";
  if (n.status === "paused") return "var(--warn)";
  return n.exit_code === 0 || n.exit_code === null ? "var(--muted)" : "var(--danger)";
};

const clip = (s: string, n = 30) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const label = (n: Node) => n.status === "exited" ? `exited ${n.exit_code ?? ""}`.trim() : n.status;

const goalOf = (taskId: string, tasks: Map<string, BoardTask>) => {
  let id = taskId;
  for (let i = 0; i < 50; i++) {
    const p = tasks.get(id)?.parent_id;
    if (!p) break;
    id = p;
  }
  return id;
};

interface Group { goal: string; y: number }

function layout(g: Graph, tasks: Map<string, BoardTask>) {
  const ids = new Set(g.nodes.map((n) => n.id));
  const children = new Map<string, Node[]>();
  const roots: Node[] = [];
  for (const n of g.nodes) {
    if (n.parent_id && ids.has(n.parent_id)) children.set(n.parent_id, [...(children.get(n.parent_id) ?? []), n]);
    else roots.push(n);
  }
  const byGoal = new Map<string, Node[]>();
  for (const r of roots) {
    const goal = goalOf(r.task_id, tasks);
    byGoal.set(goal, [...(byGoal.get(goal) ?? []), r]);
  }
  const pos = new Map<string, { x: number; y: number }>();
  const groups: Group[] = [];
  let row = 0, y = PAD, maxDepth = 0;
  const place = (n: Node, depth: number): number => {
    maxDepth = Math.max(maxDepth, depth);
    const kids = children.get(n.id) ?? [];
    const start = row;
    if (!kids.length) row++;
    const ys = kids.map((k) => place(k, depth + 1));
    const py = kids.length ? (ys[0]! + ys[ys.length - 1]!) / 2 : start;
    pos.set(n.id, { x: PAD + depth * (W + GX), y: y + py * (H + GY) });
    return py;
  };
  for (const [goal, rs] of byGoal) {
    const gy = y;
    y += GROUP_H;
    row = 0;
    rs.forEach((r) => place(r, 0));
    groups.push({ goal, y: gy });
    y += row * H + Math.max(row - 1, 0) * GY + GROUP_GAP;
  }
  return {
    pos,
    groups,
    width: PAD * 2 + (maxDepth + 1) * W + maxDepth * GX,
    height: y - GROUP_GAP + PAD,
  };
}

const STATUSES: [BoardTask["status"], string][] = [
  ["backlog", "Backlog"], ["todo", "Todo"], ["in_progress", "In progress"], ["in_review", "In review"],
  ["blocked", "Needs human"], ["done", "Done"], ["cancelled", "Cancelled"],
];
const DAY = 86400000;

const usePersisted = (key: string, initial: string) => {
  const [value, set] = useState(() => localStorage.getItem(key) ?? initial);
  return [value, (v: string) => { set(v); localStorage.setItem(key, v); }] as const;
};

export function Agents() {
  const [selected, inspect] = useState<string | null>(null);
  const [boardLive, setBoardLive] = useState(false);
  const [graph, setGraph] = useState<Graph | null>(null);
  const [tasks, setTasks] = useState(new Map<string, BoardTask>());
  const [connected, setConnected] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [active, setActive] = usePersisted("tt.project", "");
  const [status, setStatus] = useState("");
  const [historyOpen, setHistoryOpen] = usePersisted("tt.agents.history", "");
  const [graphOpen, setGraphOpen] = usePersisted("tt.agents.graph", "");
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    fetch("/api/projects").then((r) => r.json()).then((ps) => { setProjects(ps); setProjectsLoaded(true); });
    const es = new EventSource("/api/agents/stream");
    es.onmessage = (e) => { setGraph(JSON.parse(e.data)); setConnected(true); };
    es.onerror = () => setConnected(false);
    const board = new EventSource("/api/stream");
    board.onopen = () => setBoardLive(true);
    board.onerror = () => setBoardLive(false);
    board.onmessage = (e) => setTasks(new Map((JSON.parse(e.data) as BoardTask[]).map((t) => [t.id, t])));
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => { es.close(); board.close(); clearInterval(timer); };
  }, []);

  const title = (id: string) => tasks.get(id)?.title ?? id;
  const matches = (t: BoardTask | undefined) => t
    ? (!active || t.project_id === active) && (!status || t.status === status)
    : !active && !status;
  const filtering = Boolean(active || status);
  const visibleTasks = [...tasks.values()].filter(matches)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const sessions = [...(graph?.nodes ?? [])].reverse().filter(n => matches(tasks.get(n.task_id)));
  const shown = useMemo(() => {
    if (!graph) return null;
    const ids = new Set(sessions.map(n => n.id));
    return { nodes: graph.nodes.filter(n => ids.has(n.id)), edges: graph.edges.filter(e => ids.has(e.from) && ids.has(e.to)) };
  }, [graph, tasks, active, status]);
  const lay = useMemo(() => (shown && graphOpen ? layout(shown, tasks) : null), [shown, tasks, graphOpen]);
  const session = graph?.nodes.find(n => n.id === selected);

  const attention = visibleTasks.filter(attentionReason);
  const waiting = visibleTasks.filter(t => !attentionReason(t) && waitingReason(t));
  const running = sessions.filter(n => n.status !== "exited");
  const failed = (n: Node) => n.status === "exited" && n.exit_code !== null && n.exit_code !== 0;
  const failures = sessions.filter(n => failed(n) && n.ended_at && now - Date.parse(n.ended_at) < DAY);
  const history = sessions.filter(n => n.status === "exited" && !failures.includes(n));

  const row = (t: BoardTask | undefined, n: Node | undefined, note: ReactNode) => {
    const current = Boolean(t && n && t.session?.id === n.id);
    const update = t && (t.question || (t.poll?.status === "open" && t.poll.question) ||
      (t.merge?.outcome === "failed" && t.merge.reason) || ((current || !n) && t.last_update));
    const at = n ? new Date(n.ended_at ?? n.started_at) : t && new Date(t.updated_at);
    return <article key={n?.id ?? t!.id}>
      <div>{n ? <><strong>{AGENT_NAMES[n.agent]}</strong> <code>{n.id}</code><div style={{ color: colour(n) }}>{label(n)}</div></>
        : <strong>{t?.assignee ?? "Unassigned"}</strong>}</div>
      <div><strong>{title(n?.task_id ?? t!.id)}</strong>
        <div>{n?.task_id ?? t!.id} {note && <>· {note}</>} {update && <>· {update}</>}</div>
      </div>
      <time>{n ? (n.ended_at ? "Ended" : "Started") : "Updated"} {at?.toLocaleString()}</time>
      {n && <button onClick={() => inspect(n.id)}>Inspect</button>}
    </article>;
  };
  const sessionRow = (n: Node) => {
    const t = tasks.get(n.task_id);
    return row(t, n, t?.session?.id === n.id && <>{t.status.replace("_", " ")}</>);
  };
  const section = (heading: string, rows: ReactNode[], empty?: string) => (
    <section className="agent-group" aria-label={heading}>
      <h2>{heading} · {rows.length}</h2>
      {rows.length ? rows : empty && <p>{empty}</p>}
    </section>
  );
  const folded = (heading: string, count: number, open: string, set: (v: string) => void, body: ReactNode) => (
    <details className="agent-group" open={Boolean(open)} onToggle={e => set(e.currentTarget.open ? "1" : "")}>
      <summary><h2>{heading} · {count}</h2></summary>
      {open && body}
    </details>
  );

  const nodes = graph?.nodes ?? [];
  return (
    <>
      <TopBar page="agents" projects={projects} projectsLoaded={projectsLoaded} active={active} onSelect={setActive} connected={connected && boardLive}
        right={<span className="stat">{graph && `${running.length} running · ${attention.length} need attention · ${waiting.length} waiting`}</span>} />
      {(!connected || !boardLive) && graph && <ErrorBanner>Connection to the server lost. Reconnecting…</ErrorBanner>}
      {!graph ? <main className="graph" aria-busy><div className="graph-skeleton"><SkeletonLines n={4} /></div></main>
        : !nodes.length && !attention.length && !waiting.length ? <main className="graph"><EmptyState icon={<Bot />} title="No agents yet" hint={<>Run an agent on a task from the <a href="/">board</a> and its session shows up here.</>} /></main>
        : <>
        <nav className="agent-tabs" aria-label="Agent filters">
          <select className="input" aria-label="Filter by status" value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {STATUSES.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
          {filtering && <button className="quiet" onClick={() => { setStatus(""); setActive(""); }}>Clear filters</button>}
        </nav>
        <main className="graph">
          {section("Needs attention", attention.map(t => row(t, nodes.find(n => n.id === t.session?.id), <b style={{ color: "var(--warn)" }}>{attentionReason(t)}</b>)), "Nothing needs a human right now.")}
          {section("Waiting", waiting.map(t => row(t, undefined, waitingReason(t))), "No tasks are waiting to start.")}
          {section("Active sessions", running.map(sessionRow), "No agent is running.")}
          {section("Recent failures", failures.map(sessionRow), "No failed sessions in the last 24 hours.")}
          {folded("Older history", history.length, historyOpen, setHistoryOpen, history.length ? history.map(sessionRow) : <p>No older sessions.</p>)}
          {folded("Live graph", shown?.nodes.length ?? 0, graphOpen, setGraphOpen, lay && shown && <svg width={lay.width} height={lay.height}>
            <defs>
              <marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0 0L10 5L0 10z" fill="var(--muted)" />
              </marker>
            </defs>
            {lay.groups.map((gr) => (
              <text key={gr.goal} x={PAD} y={gr.y + 16} className="goal">
                <title>{`goal ${gr.goal}`}</title>
                {clip(title(gr.goal), 90)}
              </text>
            ))}
            {shown.edges.map((e) => {
              const a = lay.pos.get(e.from), b = lay.pos.get(e.to);
              if (!a || !b) return null;
              const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, mx = (x1 + x2) / 2;
              return <path key={`${e.from}-${e.to}`} className="edge" d={`M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`} markerEnd="url(#arrow)" />;
            })}
            {shown.nodes.map((n) => {
              const p = lay.pos.get(n.id)!;
              return (
                <g key={n.id} role="button" tabIndex={0} aria-label={`Inspect ${n.id} · ${title(n.task_id)}`} aria-pressed={selected === n.id}
                  onClick={() => inspect(n.id)} onKeyDown={e => {
                    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); inspect(n.id); }
                  }} className={`node ${n.status}`} transform={`translate(${p.x} ${p.y})`}>
                  <title>{`agent:${n.id} (${AGENT_NAMES[n.agent]})\n${title(n.task_id)}\n${label(n)}\nstarted ${n.started_at}${n.ended_at ? `\nended ${n.ended_at}` : ""}`}</title>
                  <rect width={W} height={H} rx="10" />
                  <rect width="4" height={H - 16} x="0" y="8" rx="2" fill={colour(n)} />
                  <Bot x={14} y={9} size={14} /><text x="32" y="21" className="nid">{n.id} <tspan className="nagent">{AGENT_NAMES[n.agent]}</tspan></text>
                  <text x="14" y="41" className="ntitle">{clip(title(n.task_id))}</text>
                  <circle cx={W - 14} cy="17" r="4" fill={colour(n)} />
                  <text x={W - 24} y="21" textAnchor="end" className="nstatus" fill={colour(n)}>{label(n)}</text>
                </g>
              );
            })}
          </svg>)}
        </main>
        </>}
      {session && <dialog className="agent-inspector" aria-label="Session details" ref={el => { if (el && !el.open) el.showModal(); }} onClose={() => inspect(null)}>
        <form method="dialog"><button>Close</button></form>
        <strong>{title(session.task_id)}</strong>
        <p>{AGENT_NAMES[session.agent]} · agent:{session.id} · {label(session)}</p>
        <div>Task {session.task_id} {session.parent_id && <>· Parent {session.parent_id}</>}</div>
        <div>Started {new Date(session.started_at).toLocaleString()}</div>
        {session.ended_at && <div>Ended {new Date(session.ended_at).toLocaleString()}</div>}
        <h3>Session log</h3>
        <Log id={session.id} live={session.status !== "exited"} />
      </dialog>}
    </>
  );
}
