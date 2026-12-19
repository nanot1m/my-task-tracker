import { randomBytes } from "node:crypto";
import { normalizeUrl, Store, StoreError, type Agent, type Session, type StepResult, type Task, type WorkflowRun, type WorkflowStep } from "../store.js";
import type { WorkflowNode } from "../workflow.js";
import { duration, isAgentStep, isCommandStep, needsPrStatus, nextEdge, nodeOf } from "./conditions.js";
import { stepPrompt } from "./prompts.js";
import type { CommandRun, CommandRunner } from "./command.js";
import type { HookTrigger, TaskHook } from "../hooks.js";

export const MAX_STEPS = 50;
const DEFAULT_COMMAND_TIMEOUT_MIN = 30;

export interface StepLaunch { prompt: string; actor: string; agent: Agent; model?: string; skills?: string[] }

export interface RunnerDeps {
  launchStep(task: Task, step: StepLaunch): Session;
  stopSession(sessionId: string): void;
  checkout(task: Task): string;
  runCommand: CommandRunner;
  refreshPr(taskId: string): void;
  fireHooks?(task: Task, hooks: TaskHook[], trigger: HookTrigger, key: string): void;
  onChange(): void;
}

export type StepAction = "skip" | "retry";

// Drives a task through its workflow document one step at a time. All state lives in the store, so tick() can
// continue a run after a restart; only running commands are held in memory and are restarted when lost.
export class WorkflowRunner {
  private commands = new Map<number, CommandRun>();

  constructor(private store: Store, private deps: RunnerDeps) {}

  // Null when the task has no workflow, so the caller falls back to a plain session.
  start(taskId: string, options: { agent?: Agent; model?: string } = {}): WorkflowRun | null {
    const task = this.store.get(taskId);
    const workflow = this.store.workflowForTask(task);
    if (!workflow) return null;
    const active = this.store.activeRun(taskId);
    if (active) throw new StoreError(`task ${taskId} is already running workflow ${active.workflow_name}; skip or retry its current step instead`);
    const actor = `agent:wf-${randomBytes(3).toString("hex")}`;
    if (task.assignee && task.assignee !== actor) this.store.unassign("system", taskId);
    this.store.claim(actor, taskId);
    const run = this.store.createRun(actor, taskId, workflow, { ...(options.agent && { agent: options.agent }), ...(options.model && { model: options.model }) });
    this.store.logStep(actor, taskId, `workflow ${workflow.name} v${workflow.version} started`);
    this.enter(run.id, workflow.document.entry);
    return this.store.getRun(run.id);
  }

  tick(): void {
    for (const run of this.store.activeRuns()) {
      try { this.progress(run); } catch (e) { this.finishRun(run.id, "failed", `runner error: ${e instanceof Error ? e.message : String(e)}`); }
    }
  }

  control(actor: string, taskId: string, action: StepAction): WorkflowRun {
    const run = this.store.activeRun(taskId) ?? this.store.latestRun(taskId);
    if (!run || (run.status !== "running" && run.status !== "waiting" && run.status !== "failed")) throw new StoreError(`task ${taskId} has no workflow step to ${action}`);
    const step = this.store.openStep(run.id);
    if (action === "skip") {
      if (!step) throw new StoreError(`task ${taskId} has no open workflow step`);
      this.abandon(step);
      const finished = this.store.finishStep(step.id, "skipped", { ok: true, outcome: "skipped", exit_code: null, detail: `skipped by ${actor}` });
      this.store.logStep(actor, taskId, `${step.label} skipped`);
      this.stepHooks(finished, nodeOf(run.document, step.node), "cancelled");
      this.recordOutputs(run.id, finished, nodeOf(run.document, step.node));
      this.advance(run.id, finished);
    } else {
      const node = step?.node ?? run.current;
      if (!node) throw new StoreError(`task ${taskId} has no workflow step to retry`);
      if (step) {
        this.abandon(step);
        this.store.finishStep(step.id, "failed", { ok: false, outcome: null, exit_code: null, detail: `retried by ${actor}` });
      }
      this.store.logStep(actor, taskId, `${nodeOf(run.document, node).label ?? node} retried`);
      if (run.status === "failed") this.store.updateRun(run.id, { status: "running", message: null });
      this.enter(run.id, node);
    }
    this.deps.onChange();
    return this.store.getRun(run.id);
  }

  private abandon(step: WorkflowStep) {
    const command = this.commands.get(step.id);
    if (command) { this.commands.delete(step.id); command.abort(); }
    if (step.session_id && this.store.getSession(step.session_id).status !== "exited") this.deps.stopSession(step.session_id);
  }

  private progress(run: WorkflowRun): void {
    const task = this.store.get(run.task_id);
    const step = this.store.openStep(run.id);
    if (task.status === "done" || task.status === "cancelled") {
      if (step) { this.abandon(step); this.store.finishStep(step.id, "failed", { ok: false, outcome: null, exit_code: null, detail: `task ${task.status}` }); }
      return this.finishRun(run.id, "cancelled", `task ${task.status}`);
    }
    if (!step) return this.finishRun(run.id, "failed", "run has no open step");
    const node = nodeOf(run.document, step.node);
    if (isCommandStep(node)) { if (!this.commands.has(step.id)) this.runCommand(run, step, node); return; }
    if (node.type === "ask_human") return this.checkAnswer(run, step, node);
    if (!isAgentStep(node)) return;
    if (!step.session_id) return this.launch(run, step, node);
    if (step.status === "waiting") return this.checkPr(run, step, node);
    const session = this.store.getSession(step.session_id);
    if (session.status !== "exited") return this.checkTimeout(step, node, session);
    if (session.exit_reason === "lost") {
      // The launcher resumes a session lost to a restart under the same actor; that resumed session continues the step.
      const used = new Set(this.store.steps(run.id).map((s) => s.session_id));
      const resumed = this.store.sessionsForTask(task.id).findLast((s) => s.actor === session.actor && !used.has(s.id) && s.started_at >= session.started_at);
      if (resumed) { this.store.updateStep(step.id, { session_id: resumed.id }); return; }
    }
    this.completeAgentStep(run, this.store.getStep(step.id), node, session);
  }

  private enter(runId: string, nodeId: string): void {
    const run = this.store.getRun(runId);
    const node = nodeOf(run.document, nodeId);
    if (this.store.steps(run.id).length >= MAX_STEPS) return this.finishRun(run.id, "failed", `stopped after ${MAX_STEPS} steps; the workflow probably loops without reaching an end`);
    if (node.type === "loop" || node.type === "condition") {
      const iterations = node.type === "loop" ? { ...run.iterations, [node.id]: (run.iterations[node.id] ?? 0) + 1 } : run.iterations;
      this.store.updateRun(run.id, { iterations });
      const step = this.store.startStep(run, node, "running");
      const finished = this.store.finishStep(step.id, "done", { ok: true, outcome: node.type === "loop" ? `iteration ${iterations[node.id]}` : null, exit_code: null, detail: null });
      return this.advance(run.id, finished);
    }
    if (node.type === "ask_human") {
      const step = this.store.startStep(run, node, "waiting");
      const question = node.settings?.question?.trim() || `Workflow step "${step.label}": how should the task proceed?`;
      const options = node.settings?.options?.filter((o) => o.trim()) ?? [];
      if (options.length >= 2) this.store.createPoll(run.actor, run.task_id, question, options);
      else this.store.needsHuman(run.actor, run.task_id, question);
      this.store.logStep(run.actor, run.task_id, `${step.label} waiting for a human: ${question}`);
      return this.deps.onChange();
    }
    if (isCommandStep(node)) return this.runCommand(run, this.store.startStep(run, node, "running"), node);
    this.launch(run, this.store.startStep(run, node, "waiting"), node);
  }

  // A full slot pool is not an error: the step stays waiting and the next tick tries again.
  private launch(run: WorkflowRun, step: WorkflowStep, node: WorkflowNode): void {
    const task = this.store.get(run.task_id);
    const prompt = stepPrompt(task, run, step, node, this.store.steps(run.id).filter((s) => s.id !== step.id), this.store.pullRequest(task.id));
    const s = node.settings ?? {};
    try {
      const session = this.deps.launchStep(task, { prompt, actor: run.actor, agent: s.agent ?? run.options.agent ?? "claude", model: s.model ?? run.options.model, skills: s.skills });
      this.store.updateStep(step.id, { status: "running", session_id: session.id, detail: null });
      this.store.updateRun(run.id, { status: "running" });
      this.store.logStep(run.actor, run.task_id, `${step.label} started${step.attempt > 1 ? ` (attempt ${step.attempt})` : ""} in session ${session.id}`);
      this.deps.onChange();
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      const detail = `waiting to start: ${e.message}`;
      if (step.detail !== detail) { this.store.updateStep(step.id, { detail }); this.deps.onChange(); }
    }
  }

  private runCommand(run: WorkflowRun, step: WorkflowStep, node: WorkflowNode): void {
    const task = this.store.get(run.task_id);
    const command = node.settings!.command!.trim();
    let cwd: string;
    try { cwd = this.deps.checkout(task); } catch (e) {
      return this.settle(run.id, step, node, { ok: false, outcome: "failed", exit_code: null, detail: `could not prepare worktree: ${e instanceof Error ? e.message : String(e)}` });
    }
    this.store.logStep(run.actor, run.task_id, `${step.label} running \`${command}\``);
    const handle = this.deps.runCommand(cwd, command, (node.settings?.timeout_minutes ?? DEFAULT_COMMAND_TIMEOUT_MIN) * 60_000);
    this.commands.set(step.id, handle);
    void handle.done.then(({ code, output }) => {
      if (!this.commands.delete(step.id)) return;
      const tail = output.split("\n").filter(Boolean).slice(-5).join("\n");
      this.settle(run.id, step, node, { ok: code === 0, outcome: code === 0 ? "passed" : "failed", exit_code: code, detail: `exit ${code ?? "?"}${tail ? `\n${tail}` : ""}` });
    });
  }

  private checkAnswer(run: WorkflowRun, step: WorkflowStep, node: WorkflowNode): void {
    const answer = this.store.events(run.task_id).findLast((e) => e.kind === "answer" && e.created_at >= step.started_at);
    if (!answer) return;
    const text = answer.body.replace(/^poll \w+: /, "").trim();
    this.settle(run.id, step, node, { ok: true, outcome: text, exit_code: null, detail: null });
  }

  private checkTimeout(step: WorkflowStep, node: WorkflowNode, session: Session): void {
    const minutes = node.settings?.timeout_minutes;
    if (!minutes || Date.now() - Date.parse(step.started_at) < minutes * 60_000 || step.detail?.startsWith("timed out")) return;
    this.store.updateStep(step.id, { detail: `timed out after ${minutes} minutes` });
    this.store.logStep("system", step.task_id, `${step.label} timed out after ${minutes} minutes; stopping its session`);
    this.deps.stopSession(session.id);
  }

  private completeAgentStep(run: WorkflowRun, step: WorkflowStep, node: WorkflowNode, session: Session): void {
    const ok = session.exit_code === 0;
    const detail = step.detail ?? (ok ? null : `session ${session.id} ${session.exit_reason ?? "exited"} (exit ${session.exit_code ?? "none"})`);
    if (ok && needsPrStatus(run.document, node.id) && this.prState(run.task_id).known === false) {
      this.store.updateStep(step.id, { status: "waiting", detail: "waiting for GitHub to report mergeability" });
      this.store.updateRun(run.id, { status: "waiting" });
      this.deps.refreshPr(run.task_id);
      return this.deps.onChange();
    }
    this.settle(run.id, step, node, { ok, outcome: step.outcome, exit_code: session.exit_code, detail });
  }

  private checkPr(run: WorkflowRun, step: WorkflowStep, node: WorkflowNode): void {
    if (!this.prState(run.task_id).known) return;
    this.settle(run.id, step, node, { ok: true, outcome: step.outcome, exit_code: 0, detail: null });
  }

  private prState(taskId: string): { known: boolean; mergeable: boolean } {
    const url = this.store.pullRequest(taskId);
    if (!url) return { known: true, mergeable: false };
    const pr = this.store.prStatuses().get(normalizeUrl(url));
    if (!pr || (pr.mergeability === "unknown" && pr.state !== "merged" && pr.state !== "closed")) return { known: false, mergeable: false };
    return { known: true, mergeable: pr.state === "merged" || pr.mergeability === "clean" };
  }

  private settle(runId: string, step: WorkflowStep, node: WorkflowNode, result: StepResult): void {
    const finished = this.store.finishStep(step.id, result.ok ? "done" : "failed", result);
    const run = this.store.getRun(runId);
    const summary = `${step.label} ${result.ok ? "done" : "failed"} in ${duration(finished)}${result.outcome && result.outcome !== "done" ? ` · ${result.outcome}` : ""}`;
    this.store.logStep(run.actor, run.task_id, result.detail ? `${summary}\n${result.detail}` : summary);
    this.stepHooks(finished, node, result.ok ? "done" : "failed");
    if (!result.ok && node.type !== "run_command" && node.type !== "test") {
      const retries = node.settings?.retries ?? 0;
      if (step.attempt <= retries) { this.store.logStep(run.actor, run.task_id, `${step.label} retrying (${step.attempt}/${retries})`); return this.enter(run.id, node.id); }
      return this.finishRun(run.id, "failed", `${step.label} failed: ${result.detail ?? "no detail"}`);
    }
    this.recordOutputs(run.id, finished, node);
    this.advance(run.id, finished);
  }

  private stepHooks(step: WorkflowStep, node: WorkflowNode, trigger: HookTrigger): void {
    const hooks = node.settings?.hooks;
    if (hooks?.length) this.deps.fireHooks?.(this.store.get(step.task_id), hooks, trigger, `step:${step.id}`);
  }

  private recordOutputs(runId: string, step: WorkflowStep, node: WorkflowNode): void {
    const run = this.store.getRun(runId);
    const outputs = { ...run.outputs, outcome: step.outcome ?? undefined };
    if (node.type === "test") outputs.tests_passed = step.result?.ok === true && step.outcome !== "failed";
    if (node.type === "ask_human" && step.outcome && step.outcome !== "skipped") outputs.answer = step.outcome;
    if (node.type === "open_pr" || node.type === "resolve_conflicts") outputs.pr_mergeable = this.prState(run.task_id).mergeable;
    this.store.updateRun(runId, { outputs });
  }

  private advance(runId: string, step: WorkflowStep): void {
    const run = this.store.getRun(runId);
    const edge = nextEdge(run, step);
    if (!edge) return this.finishRun(run.id, "done", `finished after ${step.label}`);
    this.enter(run.id, edge.to);
  }

  private finishRun(runId: string, status: "done" | "failed" | "cancelled", message: string): void {
    const run = this.store.updateRun(runId, { status, message });
    this.store.logStep(run.actor, run.task_id, `workflow ${run.workflow_name} ${status}: ${message}`);
    this.deps.onChange();
  }
}
