import React from "react";
import type { Task } from "./types";
import "./ChildProgress.css";

// Dependencies still holding a child back; a running session means it already started, so none apply.
export function waitingOn(t: Task): string[] {
  if (t.status === "done" || t.status === "cancelled" || t.status === "in_review" || t.session?.status === "running") return [];
  return t.blocked_by ?? [];
}

function stage(t: Task) {
  if (t.status === "done") return "completed";
  if (t.status === "cancelled") return "cancelled";
  if (t.question || t.poll?.status === "open") return "blocked on input";
  if (t.waiting) return "queued for slot";
  const deps = waitingOn(t);
  if (deps.length) return "queued · waiting for " + deps.map((id) => "#" + id).join(", ");
  if (t.session?.status === "paused") return "blocked (paused)";
  if (t.status === "blocked") return "blocked";
  if (t.status === "in_review") return "in review";
  if (t.session?.status === "running") return "active";
  if (t.session?.status === "exited" && t.status === "in_progress") return "stopped";
  return t.status === "in_progress" ? "active" : "to start";
}

export function ChildProgress({ parent, tasks }: { parent: Task; tasks: Task[] }) {
  if (!tasks.length) return null;
  const counts = new Map<string, number>();
  for (const child of tasks) {
    const label = stage(child);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const done = counts.get("completed") ?? 0;
  counts.delete("completed");
  const pending = tasks.length - done - (counts.get("cancelled") ?? 0);
  const state = stage(parent);
  const verification = parent.status === "cancelled" ? "parent cancelled"
    : pending ? `waiting on ${pending} of ${tasks.length} subtasks`
    : !done ? "all children cancelled"
    : parent.status === "done" ? "parent completed"
    : state === "to start" ? "ready"
    : "parent " + state;

  return <div className="child-progress" aria-live="polite">
    <strong>{done}/{tasks.length} completed</strong>
    {[...counts].map(([label, count]) => <span key={label}> · {count} {label}</span>)}
    <div title={parent.status !== "cancelled" && parent.status !== "done"
      ? (pending ? "Run schedules the ready subtasks; the parent waits here until all are done." : "Run starts the verification session.") : undefined}>
      Final verification · {verification}</div>
  </div>;
}

export function childReason(t: Task) {
  const label = stage(t);
  if (label === "blocked on input") return t.question || "Awaiting poll";
  if (label === "blocked" && t.last_update) return "Blocked · " + t.last_update;
  return label;
}
