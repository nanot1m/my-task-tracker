import { Log, type Task as BoardTask } from "./App";
import { attentionReason, elapsed, outcome, since } from "./activity";
import { Bot } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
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
  model: string | null;
  status: SessionStatus;
  exit_code: number | null;
  exit_reason: string | null;
  started_at: string;
  ended_at: string | null;
  project: string | null;
  task_title: string;
  question: string | null;
  poll: { question: string; options: string[] } | null;
  last_activity_at: string | null;
  last_activity: string | null;
}
interface Graph { nodes: Node[]; edges: { from: string; to: string }[] }


const W = 260, H = 58, GX = 36, GY = 28, PAD = 24, GROUP_H = 30, GROUP_GAP = 20;

const colour = (n: Node) => `var(--${outcome(n).tone})`;

const clip = (s: string, n = 30) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const label = (n: Node) => outcome(n).text;

const useNow = () => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
};

function Details({ n, now }: { n: Node; now: number }) {
  const pending = n.question ?? n.poll?.question;
  return <dl className="session-facts">
    <dt>Project</dt><dd>{n.project ?? <i>none</i>}</dd>
    <dt>Model</dt><dd>{n.model ?? <i>agent default</i>}</dd>
    <dt>{n.ended_at ? "Ran for" : "Elapsed"}</dt><dd>{elapsed(n, now)}</dd>
    <dt>Last activity</dt>
    <dd>{n.last_activity_at ? <>{since(n.last_activity_at, now)}{n.last_activity && <> · {n.last_activity}</>}</> : <i>no log yet</i>}</dd>
    {pending && <><dt>Waiting on human</dt><dd>{pending}</dd></>}
  </dl>;
}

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

export function Agents() {
  const [view, setView] = useState<"Current" | "History" | "Graph">("Current");
  const [selected, inspect] = useState<string | null>(null);
  const [boardLive, setBoardLive] = useState(false);
  const [graph, setGraph] = useState<Graph | null>(null);
  const [tasks, setTasks] = useState(new Map<string, BoardTask>());
  const [connected, setConnected] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [active, setActive] = useState(() => localStorage.getItem("tt.project") ?? "");
  const now = useNow();
  const select = (id: string) => { setActive(id); localStorage.setItem("tt.project", id); };

  useEffect(() => {
    fetch("/api/projects").then((r) => r.json()).then((ps) => { setProjects(ps); setProjectsLoaded(true); });
    const es = new EventSource("/api/agents/stream");
    es.onmessage = (e) => { setGraph(JSON.parse(e.data)); setConnected(true); };
    es.onerror = () => setConnected(false);
    const board = new EventSource("/api/stream");
    board.onopen = () => setBoardLive(true);
    board.onerror = () => setBoardLive(false);
    board.onmessage = (e) => setTasks(new Map((JSON.parse(e.data) as BoardTask[]).map((t) => [t.id, t])));
    return () => { es.close(); board.close(); };
  }, []);

  const lay = useMemo(() => (graph && view === "Graph" ? layout(graph, tasks) : null), [graph, tasks, view]);
  const title = (id: string) => tasks.get(id)?.title ?? nodes.find(n => n.task_id === id)?.task_title ?? id;
  const nodes = graph?.nodes ?? [];
  const session = nodes.find(n => n.id === selected);
  const attention = (n: Node) => {
    const t = tasks.get(n.task_id);
    return t?.session?.id === n.id && attentionReason(t);
  };
  const recent = [...nodes].reverse();
  const urgent = recent.filter(attention);
  const running = recent.filter(n => n.status !== "exited" && !attention(n));
  const history = recent.filter(n => n.status === "exited");
  const section = (heading: string, rows: Node[]) => rows.length > 0 && (
    <section className="agent-group">
      <h2>{heading} · {rows.length}</h2>
      {rows.map(n => {
        const t = tasks.get(n.task_id);
        const current = t?.session?.id === n.id;
        const reason = attention(n);
        const pending = n.question ?? n.poll?.question ?? null;
        const update = current && (pending || (t.merge?.outcome === "failed" && t.merge.reason) || t.last_update);
        const live = n.status !== "exited";
        return <article key={n.id}>
          <div><strong>{AGENT_NAMES[n.agent]}</strong> <code>{n.id}</code>
            <div style={{ color: colour(n) }}>{label(n)}</div>
            <div>{n.model ?? "default model"}</div>
          </div>
          <div><strong>{title(n.task_id)}</strong>
            <div>{n.project && <>{n.project} · </>}{n.task_id} {reason ? <b style={{ color: "var(--warn)" }}>· {reason}</b> : current && <>· {t.status.replace("_", " ")}</>} {update && <>· {update}</>}</div>
            {live && <div>{n.last_activity_at ? <>{since(n.last_activity_at, now)}: {n.last_activity ?? "started"}</> : "no output yet"}</div>}
          </div>
          <time title={new Date(n.ended_at ?? n.started_at).toLocaleString()}>{live ? `${elapsed(n, now)} elapsed` : `ended ${since(n.ended_at!, now)}`}</time>
          <button onClick={() => inspect(n.id)}>Inspect</button>
        </article>;
      })}
    </section>
  );

  return (
    <>
      <TopBar page="agents" projects={projects} projectsLoaded={projectsLoaded} active={active} onSelect={select} connected={connected && boardLive}
        right={<span className="stat">{graph && `${nodes.filter(n => n.status === "running").length} running · ${urgent.length} need attention`}</span>} />
      {(!connected || !boardLive) && graph && <ErrorBanner>Connection to the server lost. Reconnecting…</ErrorBanner>}
      {!graph ? <main className="graph" aria-busy><div className="graph-skeleton"><SkeletonLines n={4} /></div></main>
        : !nodes.length ? <main className="graph"><EmptyState icon={<Bot />} title="No agents yet" hint={<>Run an agent on a task from the <a href="/">board</a> and its session shows up here.</>} /></main>
        : <>
        <nav className="agent-tabs" aria-label="Agent views">
          {(["Current", "History", "Graph"] as const).map(v =>
            <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>{v}</button>)}
        </nav>
        <main className="graph" key={view}>
          {view === "Current" && <>
            {section("Needs attention", urgent)}
            {section("Active sessions", running)}
            {!urgent.length && !running.length && <EmptyState icon={<Bot />} title="No current sessions" hint="Open History to inspect past sessions." />}
          </>}
          {view === "History" && (history.length ? section("Exited sessions", history) : <p>No exited sessions yet.</p>)}
          {lay && <svg width={lay.width} height={lay.height}>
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
            {graph.edges.map((e) => {
              const a = lay.pos.get(e.from), b = lay.pos.get(e.to);
              if (!a || !b) return null;
              const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, mx = (x1 + x2) / 2;
              return <path key={`${e.from}-${e.to}`} className="edge" d={`M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`} markerEnd="url(#arrow)" />;
            })}
            {graph.nodes.map((n) => {
              const p = lay.pos.get(n.id)!;
              return (
                <g key={n.id} role="button" tabIndex={0} aria-label={`Inspect ${n.id} · ${title(n.task_id)}`}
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
          </svg>}
        </main>
        </>}
      {session && <dialog className="agent-inspector" aria-label="Session details" ref={el => { if (el && !el.open) el.showModal(); }} onClose={() => inspect(null)}>
        <form method="dialog"><button>Close</button></form>
        <strong>{title(session.task_id)}</strong>
        <p>{AGENT_NAMES[session.agent]} · agent:{session.id} · {label(session)}</p>
        <div>Task {session.task_id} {session.parent_id && <>· Parent {session.parent_id}</>}</div>
        <div>Started {new Date(session.started_at).toLocaleString()}</div>
        {session.ended_at && <div>Ended {new Date(session.ended_at).toLocaleString()}</div>}
        <Details n={session} now={now} />
        <h3>Session log</h3>
        <Log id={session.id} live={session.status !== "exited"} />
      </dialog>}
    </>
  );
}
