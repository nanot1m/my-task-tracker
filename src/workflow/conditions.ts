import type { WorkflowRun, WorkflowStep } from "../store.js";
import type { EdgeCondition, WorkflowDocument, WorkflowEdge, WorkflowNode } from "../workflow.js";

export const AGENT_NODE_TYPES = new Set(["plan", "implement", "test", "review", "resolve_conflicts", "open_pr", "custom_prompt"]);

export const nodeOf = (doc: WorkflowDocument, id: string): WorkflowNode => {
  const node = doc.nodes.find((n) => n.id === id);
  if (!node) throw new Error(`workflow node ${id} is missing from the run document`);
  return node;
};

export const isCommandStep = (node: WorkflowNode) => node.type === "run_command" || (node.type === "test" && !!node.settings?.command?.trim());
export const isAgentStep = (node: WorkflowNode) => AGENT_NODE_TYPES.has(node.type) && !isCommandStep(node);

export const outgoing = (doc: WorkflowDocument, node: string): WorkflowEdge[] => doc.edges.filter((e) => e.from === node);

export const needsPrStatus = (doc: WorkflowDocument, node: string) => outgoing(doc, node).some((e) => e.condition?.kind === "pr_mergeable" || e.condition?.kind === "pr_not_mergeable");

const answerMatches = (answer: string | undefined, c: Extract<EdgeCondition, { kind: "human_answer" }>) => {
  if (answer === undefined) return false;
  if (c.equals !== undefined) {
    const want = c.equals.trim().toLowerCase();
    return answer.split(",").map((a) => a.trim().toLowerCase()).includes(want);
  }
  if (c.matches !== undefined) return new RegExp(c.matches, "i").test(answer);
  return true;
};

export const holds = (condition: EdgeCondition | undefined, run: WorkflowRun, step: WorkflowStep): boolean => {
  const o = run.outputs;
  switch (condition?.kind) {
    case undefined:
    case "always": return true;
    case "tests_passed": return o.tests_passed === true;
    case "tests_failed": return o.tests_passed === false;
    case "pr_mergeable": return o.pr_mergeable === true;
    case "pr_not_mergeable": return o.pr_mergeable === false;
    case "human_answer": return answerMatches(o.answer, condition);
    case "iterations_below": return (run.iterations[step.node] ?? 0) < condition.max;
  }
};

// First outgoing edge whose condition holds, in document order; null ends the run.
export const nextEdge = (run: WorkflowRun, step: WorkflowStep): WorkflowEdge | null => outgoing(run.document, step.node).find((e) => holds(e.condition, run, step)) ?? null;

export const duration = (step: Pick<WorkflowStep, "started_at" | "ended_at">): string => {
  const ms = Date.parse(step.ended_at ?? new Date().toISOString()) - Date.parse(step.started_at);
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};
