import { Log, useSessionLog } from "./board/Log";
import { fetchProjects } from "./api/projects";
import { openStream } from "./api/stream";
import { taskLink } from "./routes";
import type { Task as BoardTask } from "./types";
import { attentionReason, elapsed, outcome, since, waitingReason } from "./activity";
import { useDesktopBadge } from "./desktop";
import { Bot } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ExternalLink, MessageCircle, ScrollText } from "lucide-react";
import { TopBar } from "./shell";
import type { Project } from "./Sidebar";
import { EmptyState, ErrorBanner, SkeletonLines } from "./ui";
import "./Agents.css";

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
  project_id: string | null;
  project: string | null;
  task_title: string;
  task_status: BoardTask["status"];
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

function Inspector({ n, all, title, now, inspect }: { n: Node; all: Node[]; title: (id: string) => string; now: number; inspect: (id: string | null) => void }) {
  const live = n.status !== "exited";
  const { lines, stale } = useSessionLog(n.id, live);
  const errors = lines.filter(l => l.kind === "stderr").slice(-5);
  const related = all.filter(o => o.id !== n.id && (o.id === n.parent_id || o.parent_id === n.id || o.task_id === n.task_id));
  const relation = (o: Node) => o.id === n.parent_id ? "launched this session" : o.parent_id === n.id ? "launched by this session" : "same task";
  return <dialog className="agent-inspector" aria-label="Session details" ref={el => { if (el && !el.open) el.showModal(); }} onClose={() => inspect(null)}>
    <form method="dialog"><button>Close</button></form>
    <strong>{title(n.task_id)}</strong>
    <p>{AGENT_NAMES[n.agent]} · agent:{n.id} · <span style={{ color: colour(n) }}>{label(n)}</span></p>
    <nav className="inspector-links" aria-label="Open elsewhere">
      <a className="btn" href={taskLink(n.task_id)}><MessageCircle /> Task chat</a>
      <a className="btn quiet" href={taskLink(n.task_id, n.id)}><ScrollText /> Log on board</a>
      <a className="btn quiet" href={`/api/sessions/${n.id}/log`} target="_blank" rel="noreferrer"><ExternalLink /> Raw log</a>
    </nav>
    <div>Task {n.task_id} {n.parent_id && <>· Parent {n.parent_id}</>}</div>
    <div>Started {new Date(n.started_at).toLocaleString()}</div>
    {n.ended_at && <div>Ended {new Date(n.ended_at).toLocaleString()}</div>}
    <Details n={n} now={now} />
    <h3>Errors</h3>
    {stale ? <p className="hint">Log unavailable · retrying…</p>
      : errors.length ? <pre className="log errors">{errors.map((l, i) => <div key={i} className="stderr">{l.text}</div>)}</pre>
      : <p className="hint">{lines.length ? "No errors in the latest output." : "No output yet."}</p>}
    <h3>Related sessions</h3>
    {related.length ? <ul className="related">
      {related.map(o => <li key={o.id}>
        <button className="quiet" onClick={() => inspect(o.id)}>{AGENT_NAMES[o.agent]} <code>{o.id}</code></button>
        <span style={{ color: colour(o) }}>{label(o)}</span> · {relation(o)}{o.task_id !== n.task_id && <> · {title(o.task_id)}</>}
      </li>)}
    </ul> : <p className="hint">No other sessions on this task.</p>}
    <h3>Session log</h3>
    <Log id={n.id} live={live} />
  </dialog>;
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

const STATUSES: [BoardTask["status"], string][] = [
  ["backlog", "Backlog"], ["todo", "Todo"], ["in_progress", "In progress"], ["in_review", "In review"],
  ["blocked", "Needs human"], ["done", "Done"], ["cancelled", "Cancelled"],
];
const DAY = 86400000;

const usePersisted = (key: string, initial: string) => {
  const [value, set] = useState(() => localStorage.getItem(key) ?? initial);
  return [value, (v: string) => { set(v); localStorage.setItem(key, v); }] as const;
};

const sessionFromHash = () => /^#\/session\/([^/]+)$/.exec(location.hash)?.[1] ?? null;

export function Agents() {
  const [selected, setSelected] = useState<string | null>(sessionFromHash);
  const inspect = (id: string | null) => {
    setSelected(id);
    if (id) location.hash = `#/session/${id}`;
    else if (location.hash) window.history.replaceState(null, "", location.pathname);
  };
  useEffect(() => {
    const h = () => setSelected(sessionFromHash());
    addEventListener("hashchange", h);
    return () => removeEventListener("hashchange", h);
  }, []);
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
  const now = useNow();
  useDesktopBadge([...tasks.values()].filter(attentionReason).length);

  useEffect(() => {
    fetchProjects().then((ps) => { setProjects(ps); setProjectsLoaded(true); });
    const closeGraph = openStream("/api/agents/stream", { message: (data) => { setGraph(JSON.parse(data)); setConnected(true); }, error: () => setConnected(false) });
    const closeBoard = openStream("/api/stream", {
      open: () => setBoardLive(true),
      error: () => setBoardLive(false),
      message: (data) => setTasks(new Map((JSON.parse(data) as BoardTask[]).map((t) => [t.id, t]))),
    });
    return () => { closeGraph(); closeBoard(); };
  }, []);

  const nodes = graph?.nodes ?? [];
  const title = (id: string) => tasks.get(id)?.title ?? nodes.find(n => n.task_id === id)?.task_title ?? id;
  const matches = (t: Pick<BoardTask, "project_id" | "status"> | undefined) =>
    Boolean(t) && (!active || t!.project_id === active) && (!status || t!.status === status);
  const filtering = Boolean(active || status);
  const visibleTasks = [...tasks.values()].filter(matches)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const sessions = [...nodes].reverse().filter(n => matches(tasks.get(n.task_id) ?? { project_id: n.project_id, status: n.task_status }));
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
    const pending = n?.question ?? n?.poll?.question ?? null;
    const update = t && (pending || t.question || (t.poll?.status === "open" && t.poll.question) ||
      (t.merge?.outcome === "failed" && t.merge.reason) || ((current || !n) && t.last_update));
    const live = n ? n.status !== "exited" : false;
    const project = n?.project ?? projects.find(p => p.id === t?.project_id)?.name;
    return <article key={n?.id ?? t!.id}>
      <div>{n ? <><strong>{AGENT_NAMES[n.agent]}</strong> <code>{n.id}</code>
          <div style={{ color: colour(n) }}>{label(n)}</div>
          <div>{n.model ?? "default model"}</div></>
        : <strong>{t?.assignee ?? "Unassigned"}</strong>}</div>
      <div><strong>{title(n?.task_id ?? t!.id)}</strong>
        <div>{project && <>{project} · </>}{n?.task_id ?? t!.id} {note && <>· {note}</>} {update && <>· {update}</>}</div>
        {live && n && <div>{n.last_activity_at ? <>{since(n.last_activity_at, now)}: {n.last_activity ?? "started"}</> : "no output yet"}</div>}
      </div>
      {n ? <time title={new Date(n.ended_at ?? n.started_at).toLocaleString()}>{live ? `${elapsed(n, now)} elapsed` : `ended ${since(n.ended_at!, now)}`}</time>
        : t && <time title={new Date(t.updated_at).toLocaleString()}>updated {since(t.updated_at, now)}</time>}
      <div className="row-actions">
        <a className="btn quiet" href={taskLink(n?.task_id ?? t!.id)} title="Open the task chat on the board"><MessageCircle /> Chat</a>
        {n && <button onClick={() => inspect(n.id)}>Inspect</button>}
      </div>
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
      {session && <Inspector key={session.id} n={session} all={nodes} title={title} now={now} inspect={inspect} />}
    </>
  );
}
