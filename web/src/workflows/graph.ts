import type { Edge, Node } from "@xyflow/react";
import { CONDITIONS_BY_NODE, CONDITION_KINDS, NODE_TYPES, workflowErrors, type ConditionKind, type EdgeCondition, type NodeSettings, type NodeType, type WorkflowDocument, type WorkflowEdge, type WorkflowNode } from "../../../src/workflow";

export { CONDITION_KINDS, NODE_TYPES, workflowErrors };
export type { ConditionKind, EdgeCondition, NodeSettings, NodeType, WorkflowDocument, WorkflowEdge, WorkflowNode };

export const NODE_LABELS: Record<NodeType, string> = {
  plan: "Plan", implement: "Implement", test: "Test", review: "Review", resolve_conflicts: "Resolve conflicts", ask_human: "Ask human",
  open_pr: "Open PR", run_command: "Run command", custom_prompt: "Custom prompt", condition: "Condition", loop: "Loop",
};
export const NODE_HINTS: Record<NodeType, string> = {
  plan: "Agent writes a plan before touching code", implement: "Agent implements the task", test: "Run the project's tests", review: "Agent reviews the diff",
  resolve_conflicts: "Rebase and resolve merge conflicts", ask_human: "Block on a question with options", open_pr: "Push the branch and open a PR",
  run_command: "Run a shell command in the worktree", custom_prompt: "Agent session with your own instructions", condition: "Branch on an outcome", loop: "Repeat a section up to N times",
};
// Node types that launch an agent session and therefore take agent/model/instructions/skills.
export const AGENT_NODE_TYPES: NodeType[] = ["plan", "implement", "test", "review", "resolve_conflicts", "custom_prompt", "loop"];

export const CONDITION_LABELS: Record<ConditionKind, string> = {
  always: "always", tests_passed: "tests passed", tests_failed: "tests failed", pr_mergeable: "PR mergeable", pr_not_mergeable: "PR not mergeable", human_answer: "human answered", iterations_below: "iterations below",
};
export const conditionsFor = (type: NodeType | undefined): ConditionKind[] => (type && CONDITIONS_BY_NODE[type]) ?? ["always"];

export const conditionLabel = (c: EdgeCondition | undefined): string => {
  if (!c || c.kind === "always") return "";
  if (c.kind === "human_answer") return c.equals ? `= ${c.equals}` : c.matches ? `~ ${c.matches}` : CONDITION_LABELS[c.kind];
  if (c.kind === "iterations_below") return `< ${c.max} iterations`;
  return CONDITION_LABELS[c.kind];
};
export const edgeLabel = (e: WorkflowEdge): string => e.label ?? conditionLabel(e.condition);

export type GraphNodeData = { type: NodeType; label: string; settings: NodeSettings; entry: boolean; errors: string[] };
export type GraphEdgeData = { condition?: EdgeCondition; label?: string; errors: string[] };
export type GraphNode = Node<GraphNodeData, "step">;
export type GraphEdge = Edge<GraphEdgeData, "step">;

const SPACING = 260;

// Validation messages name nodes/edges by id ("node x: …", "edge y: …"); group them so each element shows its own.
export function errorsById(errors: string[]): { nodes: Map<string, string[]>; edges: Map<string, string[]>; general: string[] } {
  const nodes = new Map<string, string[]>();
  const edges = new Map<string, string[]>();
  const general: string[] = [];
  for (const err of errors) {
    const m = /^(node|edge) ([\w-]+): (.*)$/.exec(err);
    const unreachable = /^not reachable from entry [\w-]+: (.*)$/.exec(err);
    if (m) {
      const map = m[1] === "node" ? nodes : edges;
      map.set(m[2]!, [...(map.get(m[2]!) ?? []), m[3]!]);
    } else if (unreachable) {
      for (const id of unreachable[1]!.split(", ")) nodes.set(id, [...(nodes.get(id) ?? []), "not reachable from the entry node"]);
    } else general.push(err);
  }
  return { nodes, edges, general };
}

export function toGraph(doc: WorkflowDocument): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const errors = errorsById(workflowErrors(doc));
  return {
    nodes: doc.nodes.map((n, i) => ({
      id: n.id, type: "step", position: n.position ?? { x: i * SPACING, y: 0 },
      data: { type: n.type, label: n.label ?? NODE_LABELS[n.type] ?? n.type, settings: n.settings ?? {}, entry: n.id === doc.entry, errors: errors.nodes.get(n.id) ?? [] },
    })),
    edges: doc.edges.map((e) => ({ id: e.id, type: "step", source: e.from, target: e.to, label: edgeLabel(e), data: { condition: e.condition, label: e.label, errors: errors.edges.get(e.id) ?? [] } })),
  };
}

const round = (n: number) => Math.round(n);
const strip = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0))) as T;

export function toDocument(nodes: GraphNode[], edges: GraphEdge[], entry: string): WorkflowDocument {
  return {
    entry,
    nodes: nodes.map((n) => strip<WorkflowNode>({
      id: n.id, type: n.data.type, label: n.data.label === NODE_LABELS[n.data.type] ? undefined : n.data.label,
      settings: Object.keys(strip(n.data.settings)).length ? strip(n.data.settings) : undefined, position: { x: round(n.position.x), y: round(n.position.y) },
    })),
    edges: edges.map((e) => strip<WorkflowEdge>({ id: e.id, from: e.source, to: e.target, condition: e.data?.condition?.kind === "always" ? undefined : e.data?.condition, label: e.data?.label })),
  };
}

export const nextId = (base: string, taken: Iterable<string>): string => {
  const ids = new Set(taken);
  if (!ids.has(base)) return base;
  for (let n = 2; ; n++) if (!ids.has(`${base}_${n}`)) return `${base}_${n}`;
};

export function addNode(doc: WorkflowDocument, type: NodeType, position: { x: number; y: number }): WorkflowDocument {
  const id = nextId(type, doc.nodes.map((n) => n.id));
  const node: WorkflowNode = { id, type, position: { x: round(position.x), y: round(position.y) } };
  if (type === "ask_human") node.settings = { question: "", options: ["yes", "no"] };
  return { ...doc, entry: doc.nodes.length ? doc.entry : id, nodes: [...doc.nodes, node] };
}

export function removeNodes(doc: WorkflowDocument, ids: string[]): WorkflowDocument {
  const gone = new Set(ids);
  const nodes = doc.nodes.filter((n) => !gone.has(n.id));
  const entry = gone.has(doc.entry) ? nodes[0]?.id ?? doc.entry : doc.entry;
  return { entry, nodes, edges: doc.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to)) };
}

export const removeEdges = (doc: WorkflowDocument, ids: string[]): WorkflowDocument => ({ ...doc, edges: doc.edges.filter((e) => !ids.includes(e.id)) });

export function connect(doc: WorkflowDocument, from: string, to: string): WorkflowDocument {
  if (doc.edges.some((e) => e.from === from && e.to === to)) return doc;
  const id = nextId(`${from}-${to}`, doc.edges.map((e) => e.id));
  return { ...doc, edges: [...doc.edges, { id, from, to }] };
}

export const moveNode = (doc: WorkflowDocument, id: string, position: { x: number; y: number }): WorkflowDocument =>
  ({ ...doc, nodes: doc.nodes.map((n) => (n.id === id ? { ...n, position: { x: round(position.x), y: round(position.y) } } : n)) });

export const updateNode = (doc: WorkflowDocument, id: string, patch: Partial<Pick<WorkflowNode, "label" | "settings">>): WorkflowDocument =>
  ({ ...doc, nodes: doc.nodes.map((n) => (n.id === id ? strip({ ...n, ...patch }) : n)) });

export const updateSettings = (doc: WorkflowDocument, id: string, patch: Partial<NodeSettings>): WorkflowDocument =>
  updateNode(doc, id, { settings: strip({ ...(doc.nodes.find((n) => n.id === id)?.settings ?? {}), ...patch }) });

export const updateEdge = (doc: WorkflowDocument, id: string, patch: Partial<Pick<WorkflowEdge, "condition" | "label">>): WorkflowDocument =>
  ({ ...doc, edges: doc.edges.map((e) => (e.id === id ? strip({ ...e, ...patch }) : e)) });

export const setEntry = (doc: WorkflowDocument, id: string): WorkflowDocument => ({ ...doc, entry: id });

export const sameDocument = (a: WorkflowDocument, b: WorkflowDocument) => JSON.stringify(a) === JSON.stringify(b);

// Undo history: dragging emits many moves, so consecutive moves of one node collapse into a single step.
export interface History { past: WorkflowDocument[]; present: WorkflowDocument; future: WorkflowDocument[]; lastMove?: string }
export const LIMIT = 100;
export const history = (present: WorkflowDocument): History => ({ past: [], present, future: [] });
export function push(h: History, next: WorkflowDocument, moving?: string): History {
  if (sameDocument(h.present, next)) return h;
  if (moving && h.lastMove === moving) return { ...h, present: next, future: [] };
  return { past: [...h.past, h.present].slice(-LIMIT), present: next, future: [], lastMove: moving };
}
export const undo = (h: History): History => h.past.length ? { past: h.past.slice(0, -1), present: h.past.at(-1)!, future: [h.present, ...h.future] } : h;
export const redo = (h: History): History => h.future.length ? { past: [...h.past, h.present], present: h.future[0]!, future: h.future.slice(1) } : h;
