import { StoreError } from "./store/types.js";
import type { Agent } from "./store/types.js";
import { hookErrors, type TaskHook } from "./hooks.js";

export const NODE_TYPES = ["plan", "implement", "test", "review", "resolve_conflicts", "ask_human", "open_pr", "run_command", "custom_prompt", "condition", "loop"] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export const CONDITION_KINDS = ["always", "tests_passed", "tests_failed", "pr_mergeable", "pr_not_mergeable", "human_answer", "iterations_below"] as const;
export type ConditionKind = (typeof CONDITION_KINDS)[number];

export type EdgeCondition =
  | { kind: "always" }
  | { kind: "tests_passed" }
  | { kind: "tests_failed" }
  | { kind: "pr_mergeable" }
  | { kind: "pr_not_mergeable" }
  | { kind: "human_answer"; equals?: string; matches?: string }
  | { kind: "iterations_below"; max: number };

export interface NodeSettings {
  agent?: Agent;
  model?: string;
  instructions?: string;
  skills?: string[];
  timeout_minutes?: number;
  retries?: number;
  command?: string;
  question?: string;
  options?: string[];
  // Fire when this step finishes: done, failed, or cancelled when skipped.
  hooks?: TaskHook[];
}

export interface WorkflowNode {
  id: string;
  type: NodeType;
  label?: string;
  settings?: NodeSettings;
  position?: { x: number; y: number };
}

export interface WorkflowEdge {
  id: string;
  from: string;
  to: string;
  condition?: EdgeCondition;
  label?: string;
}

export interface WorkflowDocument {
  entry: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === "string" && /^[\w-]{1,64}$/.test(v);

// Which outgoing conditions make sense on a node: a branch on test results needs a test node to have run.
export const CONDITIONS_BY_NODE: Partial<Record<NodeType, ConditionKind[]>> = {
  test: ["always", "tests_passed", "tests_failed"],
  open_pr: ["always", "pr_mergeable", "pr_not_mergeable"],
  resolve_conflicts: ["always", "pr_mergeable", "pr_not_mergeable"],
  ask_human: ["always", "human_answer"],
  loop: ["always", "iterations_below"],
  condition: [...CONDITION_KINDS],
};

function conditionErrors(edge: WorkflowEdge, from: WorkflowNode | undefined): string[] {
  const c = edge.condition;
  if (c === undefined) return [];
  const where = `edge ${edge.id}`;
  if (!isRecord(c) || !CONDITION_KINDS.includes(c.kind as ConditionKind)) return [`${where}: condition kind must be one of ${CONDITION_KINDS.join(", ")}`];
  const errors: string[] = [];
  if (c.kind === "human_answer") {
    if (c.equals !== undefined && typeof c.equals !== "string") errors.push(`${where}: human_answer.equals must be a string`);
    if (c.matches !== undefined) {
      if (typeof c.matches !== "string") errors.push(`${where}: human_answer.matches must be a string`);
      else try { new RegExp(c.matches); } catch { errors.push(`${where}: human_answer.matches is not a valid regular expression`); }
    }
  }
  if (c.kind === "iterations_below" && (!Number.isInteger(c.max) || c.max < 1)) errors.push(`${where}: iterations_below.max must be a positive integer`);
  const allowed = from && (CONDITIONS_BY_NODE[from.type] ?? ["always"]);
  if (allowed && !allowed.includes(c.kind)) errors.push(`${where}: condition ${c.kind} cannot follow a ${from.type} node`);
  return errors;
}

function settingsErrors(node: WorkflowNode): string[] {
  const where = `node ${node.id}`;
  if (node.settings !== undefined && !isRecord(node.settings)) return [`${where}: settings must be an object`];
  const s: NodeSettings = node.settings ?? {};
  const errors: string[] = [];
  if (s.agent !== undefined && s.agent !== "claude" && s.agent !== "codex") errors.push(`${where}: agent must be claude or codex`);
  for (const key of ["model", "instructions", "command", "question"] as const)
    if (s[key] !== undefined && typeof s[key] !== "string") errors.push(`${where}: ${key} must be a string`);
  for (const key of ["skills", "options"] as const)
    if (s[key] !== undefined && (!Array.isArray(s[key]) || s[key].some((x) => typeof x !== "string"))) errors.push(`${where}: ${key} must be an array of strings`);
  if (s.timeout_minutes !== undefined && (!Number.isInteger(s.timeout_minutes) || s.timeout_minutes < 1)) errors.push(`${where}: timeout_minutes must be a positive integer`);
  if (s.retries !== undefined && (!Number.isInteger(s.retries) || s.retries < 0)) errors.push(`${where}: retries must be a non-negative integer`);
  if (s.hooks !== undefined) errors.push(...hookErrors(s.hooks).map((e) => `${where}: ${e}`));
  if (node.type === "run_command" && !s.command?.trim()) errors.push(`${where}: run_command needs a command`);
  if (node.type === "custom_prompt" && !s.instructions?.trim()) errors.push(`${where}: custom_prompt needs instructions`);
  return errors;
}

export function workflowErrors(input: unknown): string[] {
  if (!isRecord(input)) return ["workflow document must be an object"];
  const errors: string[] = [];
  if (!Array.isArray(input.nodes)) return ["nodes must be an array"];
  if (!Array.isArray(input.edges)) return ["edges must be an array"];
  const doc = input as unknown as WorkflowDocument;
  const nodes = new Map<string, WorkflowNode>();
  for (const [i, n] of doc.nodes.entries()) {
    if (!isRecord(n)) { errors.push(`nodes[${i}] must be an object`); continue; }
    if (!isId(n.id)) { errors.push(`nodes[${i}] needs an id (letters, digits, - or _)`); continue; }
    if (nodes.has(n.id)) { errors.push(`duplicate node id ${n.id}`); continue; }
    nodes.set(n.id, n);
    if (!NODE_TYPES.includes(n.type)) errors.push(`node ${n.id}: type must be one of ${NODE_TYPES.join(", ")}`);
    if (n.label !== undefined && typeof n.label !== "string") errors.push(`node ${n.id}: label must be a string`);
    if (n.position !== undefined && (!isRecord(n.position) || typeof n.position.x !== "number" || typeof n.position.y !== "number")) errors.push(`node ${n.id}: position must be {x, y}`);
    errors.push(...settingsErrors(n));
  }
  if (nodes.size === 0) errors.push("workflow needs at least one node");
  if (!isId(doc.entry)) errors.push("entry must name a node");
  else if (nodes.size && !nodes.has(doc.entry)) errors.push(`entry ${doc.entry} is not a node`);
  const edgeIds = new Set<string>();
  const outgoing = new Set<string>();
  const next = new Map<string, string[]>();
  for (const [i, e] of doc.edges.entries()) {
    if (!isRecord(e)) { errors.push(`edges[${i}] must be an object`); continue; }
    if (!isId(e.id)) { errors.push(`edges[${i}] needs an id`); continue; }
    if (edgeIds.has(e.id)) { errors.push(`duplicate edge id ${e.id}`); continue; }
    edgeIds.add(e.id);
    if (!isId(e.from) || !nodes.has(e.from)) errors.push(`edge ${e.id}: from ${String(e.from)} is not a node`);
    if (!isId(e.to) || !nodes.has(e.to)) errors.push(`edge ${e.id}: to ${String(e.to)} is not a node`);
    if (e.label !== undefined && typeof e.label !== "string") errors.push(`edge ${e.id}: label must be a string`);
    errors.push(...conditionErrors(e, nodes.get(e.from)));
    if (nodes.has(e.from)) outgoing.add(e.from);
    if (nodes.has(e.from) && nodes.has(e.to)) next.set(e.from, [...(next.get(e.from) ?? []), e.to]);
  }
  const reachable = new Set<string>();
  for (const stack = [doc.entry]; stack.length;) {
    const id = stack.pop()!;
    if (typeof id !== "string" || reachable.has(id)) continue;
    reachable.add(id);
    stack.push(...(next.get(id) ?? []));
  }
  if (nodes.has(doc.entry)) {
    const unreachable = [...nodes.keys()].filter((id) => !reachable.has(id));
    if (unreachable.length) errors.push(`not reachable from entry ${doc.entry}: ${unreachable.join(", ")}`);
  }
  for (const n of nodes.values()) if (n.type === "condition" && !outgoing.has(n.id)) errors.push(`node ${n.id}: a condition node needs outgoing edges`);
  return errors;
}

export function validateWorkflow(input: unknown): WorkflowDocument {
  const errors = workflowErrors(input);
  if (errors.length) throw new StoreError(`invalid workflow: ${errors.join("; ")}`);
  return input as WorkflowDocument;
}

export interface WorkflowTemplate { name: string; description: string; document: WorkflowDocument }

const step = (id: string, type: NodeType, x: number, y: number, extra: Partial<WorkflowNode> = {}): WorkflowNode => ({ id, type, position: { x, y }, ...extra });
const link = (from: string, to: string, condition?: EdgeCondition, label?: string): WorkflowEdge => ({ id: `${from}-${to}`, from, to, ...(condition && { condition }), ...(label && { label }) });

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    name: "simple",
    description: "Implement, run the tests, open a PR.",
    document: {
      entry: "implement",
      nodes: [step("implement", "implement", 0, 0), step("test", "test", 260, 0), step("open_pr", "open_pr", 520, 0)],
      edges: [link("implement", "test"), link("test", "open_pr", { kind: "tests_passed" }, "passed"), link("test", "implement", { kind: "tests_failed" }, "failed")],
    },
  },
  {
    name: "plan-first",
    description: "Plan, confirm the plan with a human, then implement, test, review and open a PR.",
    document: {
      entry: "plan",
      nodes: [
        step("plan", "plan", 0, 0),
        step("ask_human", "ask_human", 260, 0, { settings: { question: "Approve the plan?", options: ["approve", "revise"] } }),
        step("implement", "implement", 520, 0), step("test", "test", 780, 0), step("review", "review", 1040, 0), step("open_pr", "open_pr", 1300, 0),
      ],
      edges: [
        link("plan", "ask_human"),
        link("ask_human", "implement", { kind: "human_answer", equals: "approve" }, "approve"),
        link("ask_human", "plan", { kind: "human_answer", equals: "revise" }, "revise"),
        link("implement", "test"), link("test", "review", { kind: "tests_passed" }, "passed"), link("test", "implement", { kind: "tests_failed" }, "failed"),
        link("review", "open_pr"),
      ],
    },
  },
  {
    name: "tdd-loop",
    description: "Write a failing test, implement until it passes, repeat up to five times, then open a PR.",
    document: {
      entry: "write_test",
      nodes: [
        step("write_test", "custom_prompt", 0, 0, { label: "Write failing test", settings: { instructions: "Write one failing test for the next piece of behaviour the task needs. Do not implement it yet." } }),
        step("implement", "implement", 260, 0, { settings: { instructions: "Make the failing test pass with the smallest change." } }),
        step("test", "test", 520, 0),
        step("loop", "loop", 780, 0, { label: "More behaviour?", settings: { instructions: "Continue while the task still has unimplemented behaviour." } }),
        step("open_pr", "open_pr", 1040, 0),
      ],
      edges: [
        link("write_test", "implement"), link("implement", "test"),
        link("test", "loop", { kind: "tests_passed" }, "passed"), link("test", "implement", { kind: "tests_failed" }, "failed"),
        link("loop", "write_test", { kind: "iterations_below", max: 5 }, "again"), link("loop", "open_pr", undefined, "done"),
      ],
    },
  },
];

export const workflowTemplate = (name: string): WorkflowTemplate => {
  const t = WORKFLOW_TEMPLATES.find((x) => x.name === name);
  if (!t) throw new StoreError(`unknown workflow template ${name}; known: ${WORKFLOW_TEMPLATES.map((x) => x.name).join(", ")}`);
  return t;
};
