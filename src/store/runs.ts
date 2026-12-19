import type { DatabaseSync } from "node:sqlite";
import { log, newId, now, transaction } from "./db.js";
import { StoreError } from "./types.js";
import type { RunOutputs, RunStatus, RunView, StepResult, StepStatus, Workflow, WorkflowRun, WorkflowStep } from "./types.js";
import type { Store } from "../store.js";
import type { WorkflowDocument } from "../workflow.js";

interface RunRow extends Omit<WorkflowRun, "document" | "iterations" | "outputs" | "options"> { document: string; iterations: string; outputs: string; options: string }
interface StepRow extends Omit<WorkflowStep, "result"> { result: string | null }

const hydrateRun = (r: RunRow): WorkflowRun => ({ ...r, document: JSON.parse(r.document) as WorkflowDocument, options: JSON.parse(r.options) as WorkflowRun["options"], iterations: JSON.parse(r.iterations) as Record<string, number>, outputs: JSON.parse(r.outputs) as RunOutputs });
const hydrateStep = (r: StepRow): WorkflowStep => ({ ...r, result: r.result ? JSON.parse(r.result) as StepResult : null });

const ACTIVE = "status IN ('running', 'waiting')";

export class WorkflowRunStore {
  constructor(private db: DatabaseSync, private store: Store) {}

  createRun(actor: string, taskId: string, workflow: Workflow, options: WorkflowRun["options"] = {}): WorkflowRun {
    this.store.get(taskId);
    const active = this.activeRun(taskId);
    if (active) throw new StoreError(`task ${taskId} is already running workflow ${active.workflow_name}`);
    const id = newId();
    const ts = now();
    this.db.prepare(`INSERT INTO workflow_runs (id, task_id, workflow_id, workflow_name, version, document, actor, options, status, current, started_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', NULL, ?, ?)`).run(id, taskId, workflow.id, workflow.name, workflow.version, JSON.stringify(workflow.document), actor, JSON.stringify(options), ts, ts);
    return this.getRun(id);
  }

  getRun(id: string): WorkflowRun {
    const row = this.db.prepare("SELECT * FROM workflow_runs WHERE id = ?").get(id) as RunRow | undefined;
    if (!row) throw new StoreError(`workflow run ${id} not found`);
    return hydrateRun(row);
  }

  activeRun(taskId: string): WorkflowRun | null {
    const row = this.db.prepare(`SELECT * FROM workflow_runs WHERE task_id = ? AND ${ACTIVE} ORDER BY started_at DESC LIMIT 1`).get(taskId) as RunRow | undefined;
    return row ? hydrateRun(row) : null;
  }

  latestRun(taskId: string): WorkflowRun | null {
    const row = this.db.prepare("SELECT * FROM workflow_runs WHERE task_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1").get(taskId) as RunRow | undefined;
    return row ? hydrateRun(row) : null;
  }

  activeRuns(): WorkflowRun[] {
    return (this.db.prepare(`SELECT * FROM workflow_runs WHERE ${ACTIVE} ORDER BY started_at`).all() as unknown as RunRow[]).map(hydrateRun);
  }

  runViews(): Map<string, RunView> {
    const rows = this.db.prepare("SELECT * FROM workflow_runs ORDER BY started_at, rowid").all() as unknown as RunRow[];
    const latest = new Map<string, WorkflowRun>();
    for (const r of rows) latest.set(r.task_id, hydrateRun(r));
    const steps = (this.db.prepare("SELECT * FROM workflow_steps ORDER BY id").all() as unknown as StepRow[]).map(hydrateStep);
    const out = new Map<string, RunView>();
    for (const run of latest.values()) out.set(run.task_id, { ...run, steps: steps.filter((s) => s.run_id === run.id) });
    return out;
  }

  runView(id: string): RunView {
    return { ...this.getRun(id), steps: this.steps(id) };
  }

  updateRun(id: string, patch: Partial<Pick<WorkflowRun, "status" | "current" | "iterations" | "outputs" | "message">>): WorkflowRun {
    const run = this.getRun(id);
    const status: RunStatus = patch.status ?? run.status;
    const ended = status === "done" || status === "failed" || status === "cancelled" ? run.ended_at ?? now() : null;
    this.db.prepare("UPDATE workflow_runs SET status = ?, current = ?, iterations = ?, outputs = ?, message = ?, updated_at = ?, ended_at = ? WHERE id = ?")
      .run(status, patch.current === undefined ? run.current : patch.current, JSON.stringify(patch.iterations ?? run.iterations), JSON.stringify(patch.outputs ?? run.outputs),
        patch.message === undefined ? run.message : patch.message, now(), ended, id);
    return this.getRun(id);
  }

  steps(runId: string): WorkflowStep[] {
    return (this.db.prepare("SELECT * FROM workflow_steps WHERE run_id = ? ORDER BY id").all(runId) as unknown as StepRow[]).map(hydrateStep);
  }

  getStep(id: number): WorkflowStep {
    const row = this.db.prepare("SELECT * FROM workflow_steps WHERE id = ?").get(id) as StepRow | undefined;
    if (!row) throw new StoreError(`workflow step ${id} not found`);
    return hydrateStep(row);
  }

  // The step the run is on: at most one step per run is unfinished.
  openStep(runId: string): WorkflowStep | null {
    const row = this.db.prepare("SELECT * FROM workflow_steps WHERE run_id = ? AND status IN ('running', 'waiting') ORDER BY id DESC LIMIT 1").get(runId) as StepRow | undefined;
    return row ? hydrateStep(row) : null;
  }

  startStep(run: WorkflowRun, node: { id: string; type: string; label?: string }, status: StepStatus, sessionId: string | null = null): WorkflowStep {
    return transaction(this.db, () => {
      if (this.openStep(run.id)) throw new StoreError(`workflow run ${run.id} already has an open step`);
      const attempt = 1 + Number((this.db.prepare("SELECT COUNT(*) AS n FROM workflow_steps WHERE run_id = ? AND node = ?").get(run.id, node.id) as { n: number }).n);
      const id = this.db.prepare("INSERT INTO workflow_steps (run_id, task_id, node, type, label, attempt, session_id, status, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(run.id, run.task_id, node.id, node.type, node.label ?? node.id, attempt, sessionId, status, now()).lastInsertRowid;
      this.updateRun(run.id, { current: node.id, status: status === "waiting" ? "waiting" : "running" });
      return this.getStep(Number(id));
    });
  }

  updateStep(id: number, patch: Partial<Pick<WorkflowStep, "status" | "session_id" | "outcome" | "detail">>): WorkflowStep {
    const s = this.getStep(id);
    this.db.prepare("UPDATE workflow_steps SET status = ?, session_id = ?, outcome = ?, detail = ? WHERE id = ?")
      .run(patch.status ?? s.status, patch.session_id === undefined ? s.session_id : patch.session_id, patch.outcome === undefined ? s.outcome : patch.outcome, patch.detail === undefined ? s.detail : patch.detail, id);
    return this.getStep(id);
  }

  finishStep(id: number, status: Extract<StepStatus, "done" | "failed" | "skipped">, result: StepResult): WorkflowStep {
    const s = this.getStep(id);
    if (s.status !== "running" && s.status !== "waiting") throw new StoreError(`workflow step ${id} already finished`);
    this.db.prepare("UPDATE workflow_steps SET status = ?, outcome = ?, detail = COALESCE(?, detail), result = ?, ended_at = ? WHERE id = ?")
      .run(status, result.outcome, result.detail, JSON.stringify(result), now(), id);
    return this.getStep(id);
  }

  reportStepOutcome(actor: string, taskId: string, outcome: string, summary?: string): WorkflowStep {
    const run = this.activeRun(taskId);
    const step = run && this.openStep(run.id);
    if (!run || !step) throw new StoreError(`task ${taskId} has no workflow step in progress`);
    if (actor !== run.actor) throw new StoreError(`step ${step.node} belongs to ${run.actor}`);
    const label = outcome.trim().toLowerCase();
    if (!label) throw new StoreError("outcome is required");
    log(this.db, taskId, actor, "step", `${step.label}: reported ${label}${summary ? ` · ${summary}` : ""}`);
    return this.updateStep(step.id, { outcome: label, detail: summary?.trim() || null });
  }

  logStep(actor: string, taskId: string, body: string): void {
    log(this.db, taskId, actor, "step", body);
  }
}
