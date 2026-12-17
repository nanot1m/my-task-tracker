import type { Task } from "./App";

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

export function needsAttention(t: Task) {
  if (t.status === "done" || t.status === "cancelled") return false;
  const s = t.session;
  if (t.status === "blocked" || t.status === "in_review" || t.question || t.poll?.status === "open" ||
      s?.status === "paused" || (s?.status === "exited" && s.exit_code !== 0) ||
      t.merge?.outcome === "failed") return true;
  return t.artifacts.some(({ pr }) => pr?.state === "open" &&
    (pr.checks.state === "failing" || pr.review === "review_required" ||
     pr.review === "changes_requested" || pr.mergeability === "conflicts"));
}
