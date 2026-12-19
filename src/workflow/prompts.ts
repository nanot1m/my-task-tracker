import type { Task, WorkflowRun, WorkflowStep } from "../store.js";
import { conflictInstructions } from "../sessions/prompts.js";
import type { WorkflowNode } from "../workflow.js";

const describe = (s: WorkflowStep) => `- ${s.label} (${s.type}, attempt ${s.attempt}): ${s.status}${s.outcome ? ` · ${s.outcome}` : ""}${s.detail ? ` · ${s.detail}` : ""}`;

const typeInstructions = (node: WorkflowNode, run: WorkflowRun, prUrl: string | null): { text: string; outcomes: string } => {
  const laterPr = run.document.nodes.some((n) => n.type === "open_pr");
  switch (node.type) {
    case "plan":
      return { text: "Investigate the codebase and write an implementation plan: the files to change, the approach, risks and how to verify. Post the plan with post_update (or save it as a file artifact and call add_artifact). Do not change code in this step.", outcomes: "done" };
    case "implement":
      return { text: `Implement the task on this branch and commit your work.${laterPr ? " Do not open a pull request; a later step does that." : ""}`, outcomes: "done" };
    case "test":
      return { text: "Run the project's test suite, plus typecheck and lint when the project has them. Do not change code in this step: describe every failure in the summary so the next step can fix it.", outcomes: "passed or failed" };
    case "review":
      return { text: "Review the diff of this branch against the base branch for bugs, missing tests and unclear code. Fix what you find and commit, or state in the summary why it should stay.", outcomes: "done" };
    case "open_pr":
      return { text: "Push the branch and open a pull request with gh, then call add_artifact with the PR URL. If a PR already exists for this branch, push and call add_artifact with its URL instead.", outcomes: "done" };
    case "resolve_conflicts":
      return { text: prUrl ? conflictInstructions(prUrl, `task/${run.task_id}`) : "Merge the base branch into this branch, resolve every conflict preserving both intents, run the tests, commit and push.", outcomes: "done" };
    default:
      return { text: "", outcomes: "done, or a short label a later step can branch on" };
  }
};

export const stepPrompt = (task: Task, run: WorkflowRun, step: WorkflowStep, node: WorkflowNode, prior: WorkflowStep[], prUrl: string | null): string => {
  const { text, outcomes } = typeInstructions(node, run, prUrl);
  const history = prior.filter((s) => s.status !== "running" && s.status !== "waiting").slice(-8);
  return [
    "# Workflow step",
    `This task runs through the workflow "${run.workflow_name}". You are executing step "${step.label}" (${node.type}, attempt ${step.attempt}). Do only this step's work, then stop; other steps handle the rest.`,
    history.length ? `Previous steps:\n${history.map(describe).join("\n")}` : "This is the first step.",
    text,
    node.settings?.instructions?.trim() ?? "",
    `When the step is complete, call report_outcome for task ${task.id} with outcome ${outcomes} and a one-line summary, then stop. Do not call set_status done; the workflow decides what happens next.`,
  ].filter(Boolean).join("\n\n");
};
