import { useState } from "react";
import { Check, CircleDot, Hourglass, RotateCcw, SkipForward, X } from "lucide-react";
import { workflowStep } from "../api/tasks";
import type { WorkflowRun, WorkflowStep } from "../types";
import { ErrorBanner } from "../ui";
import "./WorkflowProgress.css";

export const stepDuration = (step: Pick<WorkflowStep, "started_at" | "ended_at">, now = Date.now()) => {
  const s = Math.max(0, Math.round(((step.ended_at ? Date.parse(step.ended_at) : now) - Date.parse(step.started_at)) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};

export function nodeRows(run: WorkflowRun) {
  return run.document.nodes.map((node) => {
    const visits = run.steps.filter((s) => s.node === node.id);
    const last = visits.at(-1) ?? null;
    const current = run.current === node.id && (run.status === "running" || run.status === "waiting" || run.status === "failed");
    return { id: node.id, label: node.label ?? node.id, type: node.type, last, visits: visits.length, current };
  });
}

const RUN_LABEL: Record<WorkflowRun["status"], string> = { running: "running", waiting: "waiting", done: "finished", failed: "failed", cancelled: "cancelled" };

function StepIcon({ step, current }: { step: WorkflowStep | null; current: boolean }) {
  if (!step) return <span className="wf-dot pending" aria-hidden />;
  if (step.status === "done") return <Check aria-label="done" />;
  if (step.status === "skipped") return <SkipForward aria-label="skipped" />;
  if (step.status === "failed") return <X aria-label="failed" />;
  if (step.status === "waiting") return <Hourglass aria-label="waiting" />;
  return <CircleDot aria-label={current ? "running" : "ran"} />;
}

export function WorkflowProgress({ taskId, run, compact = false }: { taskId: string; run: WorkflowRun; compact?: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = nodeRows(run);
  const active = run.status === "running" || run.status === "waiting";
  const act = async (action: "skip" | "retry") => {
    setBusy(true);
    setError(await workflowStep(taskId, action));
    setBusy(false);
  };
  const title = `Workflow ${run.workflow_name} v${run.version} · ${RUN_LABEL[run.status]}${run.message ? ` · ${run.message}` : ""}`;
  if (compact) {
    return <div className={`wf-progress compact ${run.status}`} title={title} aria-label={title}>
      {rows.map((r) => <span key={r.id} className={`wf-step ${r.last?.status ?? "pending"} ${r.current ? "current" : ""}`} title={`${r.label}${r.last ? ` · ${r.last.status}${r.last.outcome ? ` (${r.last.outcome})` : ""} · ${stepDuration(r.last)}` : ""}`}>
        <StepIcon step={r.last} current={r.current} /><span className="wf-label">{r.label}</span>
      </span>)}
    </div>;
  }
  return <div className={`wf-progress ${run.status}`}>
    <div className="wf-head">
      <strong>Workflow {run.workflow_name}</strong> <span className="wf-meta">v{run.version} · {RUN_LABEL[run.status]}</span>
      {(active || run.status === "failed") && <span className="wf-controls">
        {active && <button type="button" className="quiet" disabled={busy} title="Mark the current step as skipped and continue with the next one" onClick={() => act("skip")}><SkipForward /> Skip step</button>}
        <button type="button" className="quiet" disabled={busy} title="Stop the current step if it is running and start it again" onClick={() => act("retry")}><RotateCcw /> Retry step</button>
      </span>}
    </div>
    {run.message && !active && <div className="wf-message">{run.message}</div>}
    <ol className="wf-steps">
      {rows.map((r) => <li key={r.id} className={`${r.last?.status ?? "pending"} ${r.current ? "current" : ""}`} aria-current={r.current ? "step" : undefined}>
        <StepIcon step={r.last} current={r.current} />
        <span className="wf-label">{r.label}</span>
        <span className="wf-type">{r.type.replace("_", " ")}{r.visits > 1 ? ` · ×${r.visits}` : ""}</span>
        {r.last && <span className="wf-result">{r.last.status}{r.last.outcome && r.last.outcome !== "done" && r.last.outcome !== r.last.status ? ` · ${r.last.outcome}` : ""} · {stepDuration(r.last)}</span>}
        {r.last?.detail && <div className="wf-detail">{r.last.detail.split("\n")[0]}</div>}
      </li>)}
    </ol>
    {error && <ErrorBanner onDismiss={() => setError(null)}>{error}</ErrorBanner>}
  </div>;
}
