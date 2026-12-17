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
  status: SessionStatus;
  exit_code: number | null;
  started_at: string;
  ended_at: string | null;
}
interface Graph { nodes: Node[]; edges: { from: string; to: string }[] }
interface BoardTask { id: string; title: string; parent_id: string | null }

const W = 220, H = 58, GX = 36, GY = 28, PAD = 24, GROUP_H = 30, GROUP_GAP = 20;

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

export function Agents() {
  const [graph, setGraph] = useState<Graph | null>(null);
  const [tasks, setTasks] = useState(new Map<string, BoardTask>());
  const [connected, setConnected] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [active, setActive] = useState(() => localStorage.getItem("tt.project") ?? "");
  const select = (id: string) => { setActive(id); localStorage.setItem("tt.project", id); };

  useEffect(() => {
    fetch("/api/projects").then((r) => r.json()).then((ps) => { setProjects(ps); setProjectsLoaded(true); });
    const es = new EventSource("/api/agents/stream");
    es.onmessage = (e) => { setGraph(JSON.parse(e.data)); setConnected(true); };
    es.onerror = () => setConnected(false);
    const board = new EventSource("/api/stream");
    board.onmessage = (e) => setTasks(new Map((JSON.parse(e.data) as BoardTask[]).map((t) => [t.id, t])));
    return () => { es.close(); board.close(); };
  }, []);

  const lay = useMemo(() => (graph ? layout(graph, tasks) : null), [graph, tasks]);
  const title = (id: string) => tasks.get(id)?.title ?? id;
  const stat = useMemo(() => {
    if (!graph) return "";
    const active = graph.nodes.filter((n) => n.status !== "exited");
    const per = (["claude", "codex"] as Agent[]).map((a) => `${active.filter((n) => n.agent === a).length} ${AGENT_NAMES[a]}`).join(", ");
    return `${active.length} active of ${graph.nodes.length} (${per})`;
  }, [graph]);

  return (
    <>
      <TopBar page="agents" projects={projects} projectsLoaded={projectsLoaded} active={active} onSelect={select} connected={connected}
        right={<span className="stat">{stat}</span>} />
      {!connected && graph && <ErrorBanner>Connection to the server lost. Reconnecting…</ErrorBanner>}
      {!graph || !lay ? <main className="graph" aria-busy><div className="graph-skeleton"><SkeletonLines n={4} /></div></main>
        : !graph.nodes.length ? <main className="graph"><EmptyState icon={<Bot />} title="No agents yet" hint={<>Run an agent on a task from the <a href="/">board</a> and its session shows up here.</>} /></main>
        : (
        <main className="graph">
          <svg width={lay.width} height={lay.height}>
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
                <g key={n.id} className={`node ${n.status}`} transform={`translate(${p.x} ${p.y})`}>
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
          </svg>
        </main>
      )}
    </>
  );
}
