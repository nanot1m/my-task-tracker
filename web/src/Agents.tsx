import { useEffect, useMemo, useState } from "react";

type SessionStatus = "running" | "paused" | "exited";
interface Node {
  id: string;
  task_id: string;
  parent_id: string | null;
  status: SessionStatus;
  exit_code: number | null;
  started_at: string;
  ended_at: string | null;
}
interface Graph { nodes: Node[]; edges: { from: string; to: string }[] }
interface BoardTask { id: string; title: string }

const W = 220, H = 58, GX = 36, GY = 28, PAD = 24;

const colour = (n: Node) => {
  if (n.status === "running") return "var(--ok)";
  if (n.status === "paused") return "var(--warn)";
  return n.exit_code === 0 || n.exit_code === null ? "var(--muted)" : "var(--danger)";
};

const clip = (s: string, n = 30) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const label = (n: Node) => n.status === "exited" ? `exited ${n.exit_code ?? ""}`.trim() : n.status;

function layout(g: Graph) {
  const ids = new Set(g.nodes.map((n) => n.id));
  const children = new Map<string, Node[]>();
  const roots: Node[] = [];
  for (const n of g.nodes) {
    if (n.parent_id && ids.has(n.parent_id)) children.set(n.parent_id, [...(children.get(n.parent_id) ?? []), n]);
    else roots.push(n);
  }
  const pos = new Map<string, { x: number; y: number }>();
  let row = 0;
  const place = (n: Node, depth: number): number => {
    const kids = children.get(n.id) ?? [];
    const start = row;
    if (!kids.length) row++;
    const ys = kids.map((k) => place(k, depth + 1));
    const y = kids.length ? (ys[0]! + ys[ys.length - 1]!) / 2 : start;
    pos.set(n.id, { x: depth, y });
    return y;
  };
  roots.forEach((r) => place(r, 0));
  const depth = Math.max(0, ...[...pos.values()].map((p) => p.x));
  return {
    pos: new Map([...pos].map(([id, p]) => [id, { x: PAD + p.x * (W + GX), y: PAD + p.y * (H + GY) }])),
    width: PAD * 2 + (depth + 1) * W + depth * GX,
    height: PAD * 2 + Math.max(row, 1) * H + Math.max(row - 1, 0) * GY,
  };
}

export function Agents() {
  const [graph, setGraph] = useState<Graph | null>(null);
  const [titles, setTitles] = useState(new Map<string, string>());
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const es = new EventSource("/api/agents/stream");
    es.onmessage = (e) => { setGraph(JSON.parse(e.data)); setConnected(true); };
    es.onerror = () => setConnected(false);
    const board = new EventSource("/api/stream");
    board.onmessage = (e) => setTitles(new Map((JSON.parse(e.data) as BoardTask[]).map((t) => [t.id, t.title])));
    return () => { es.close(); board.close(); };
  }, []);

  const lay = useMemo(() => (graph ? layout(graph) : null), [graph]);

  return (
    <>
      <header>
        <h1>Agents</h1>
        <nav className="nav"><a href="/">Board</a><a href="/agents" className="on">Agents</a></nav>
        <span className="stat">{graph ? `${graph.nodes.filter((n) => n.status !== "exited").length} active of ${graph.nodes.length}` : ""}</span>
        <span className={`dot ${connected ? "on" : "off"}`} title={connected ? "live" : "disconnected"} />
      </header>
      {!graph || !lay ? <div className="empty">{connected ? "No agents yet" : "Connecting…"}</div>
        : !graph.nodes.length ? <div className="empty">No agents yet</div>
        : (
        <main className="graph">
          <svg width={lay.width} height={lay.height}>
            <defs>
              <marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0 0L10 5L0 10z" fill="var(--muted)" />
              </marker>
            </defs>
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
                  <title>{`agent:${n.id}\n${titles.get(n.task_id) ?? n.task_id}\n${label(n)}\nstarted ${n.started_at}${n.ended_at ? `\nended ${n.ended_at}` : ""}`}</title>
                  <rect width={W} height={H} rx="10" />
                  <rect width="4" height={H - 16} x="0" y="8" rx="2" fill={colour(n)} />
                  <text x="14" y="21" className="nid">🤖 {n.id}</text>
                  <text x="14" y="41" className="ntitle">{clip(titles.get(n.task_id) ?? n.task_id)}</text>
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
