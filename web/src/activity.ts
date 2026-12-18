import type { Task } from "./App";
import { pickupHint } from "./board";

export function activity(t: Task, now: number) {
  const s = t.session;
  if (t.status !== "done" && t.status !== "cancelled" &&
      (t.question || t.poll?.status === "open" || s?.status === "paused")) return "Awaiting input";
  if (s?.status === "running") return "Running";
  if (s?.status === "exited" && s.ended_at) {
    const age = now - Date.parse(s.ended_at);
    if (age >= 0 && age < 86400000) return s.exit_code === 0 ? "Completed" : s.exit_code === null ? null : "Failed";
  }
  return null;
}

export function attentionReason(t: Task) {
  if (t.status === "done" || t.status === "cancelled") return null;
  const s = t.session;
  if (t.question) return "Question";
  if (t.poll?.status === "open") return "Open poll";
  if (s?.status === "paused") return "Paused";
  if (s?.status === "exited" && s.exit_code !== 0) return s.exit_code === null ? "Interrupted" : "Failed";
  if (t.merge?.outcome === "failed") return "Merge failed";
  for (const { pr } of t.artifacts) {
    if (pr?.state !== "open") continue;
    if (pr.checks.state === "failing") return "Checks failing";
    if (pr.mergeability === "conflicts") return "Merge conflicts";
    if (pr.review === "changes_requested") return "Changes requested";
    if (pr.review === "review_required") return "Review required";
  }
  if (t.status === "blocked") return "Blocked";
  if (t.status === "in_review") return "In review";
  return null;
}

export function needsAttention(t: Task) {
  return attentionReason(t) !== null;
}

export function waitingReason(t: Task) {
  if (t.status === "done" || t.status === "cancelled") return null;
  if (t.waiting) return "waiting for slot";
  const hint = pickupHint(t);
  return hint?.tone === "waiting" ? hint.text : null;
}
