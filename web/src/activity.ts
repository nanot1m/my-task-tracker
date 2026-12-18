import type { Task } from "./types";
import { pickupHint } from "./board/tasks";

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
  if (t.next_in_line) return "Waiting for a slot, next in line";
  if (t.waiting) return t.slot ?? "waiting for slot";
  const hint = pickupHint(t);
  return hint?.tone === "waiting" ? hint.text : null;
}

export type Tone = "ok" | "warn" | "danger" | "muted";
export interface SessionLike {
  status: "running" | "paused" | "exited";
  exit_code: number | null;
  exit_reason?: string | null;
  started_at: string;
  ended_at: string | null;
}

export function outcome(s: SessionLike): { text: string; tone: Tone } {
  if (s.status === "running") return { text: "Running", tone: "ok" };
  if (s.status === "paused") return { text: "Paused", tone: "warn" };
  const code = s.exit_code === null ? "" : ` (exit ${s.exit_code})`;
  switch (s.exit_reason ?? null) {
    case "completed": return { text: "Completed", tone: "muted" };
    case "failed": return { text: `Failed${code}`, tone: "danger" };
    case "startup_failed": return { text: `Failed to start${code}`, tone: "danger" };
    case "stopped": return { text: "Stopped by user", tone: "muted" };
    case "killed": return { text: "Killed by signal", tone: "warn" };
    case "lost": return { text: "Lost while server was down", tone: "warn" };
  }
  if (s.exit_code === 0) return { text: "Completed", tone: "muted" };
  if (s.exit_code === null) return { text: "Ended · reason not recorded", tone: "muted" };
  return { text: `Failed${code}`, tone: "danger" };
}

export function duration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return m ? `${m}m ${s % 60}s` : `${s}s`;
}

export const elapsed = (s: SessionLike, now: number) => duration((s.ended_at ? Date.parse(s.ended_at) : now) - Date.parse(s.started_at));

export const since = (iso: string, now: number) => `${duration(now - Date.parse(iso))} ago`;
