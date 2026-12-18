import type { BoardTask, Status } from "../store.js";

export type UiTask = BoardTask & { waiting: boolean; pickup: string | null };

export const COLUMNS: { status: Status; title: string }[] = [
  { status: "backlog", title: "Backlog" },
  { status: "todo", title: "Todo" },
  { status: "in_progress", title: "In progress" },
  { status: "in_review", title: "In review" },
  { status: "blocked", title: "Needs human" },
  { status: "done", title: "Done" },
];

export interface Filters { query: string; status: Status | ""; assignee: string }

export const EMPTY_FILTERS: Filters = { query: "", status: "", assignee: "" };

export const filterTasks = (tasks: UiTask[], f: Filters, projectId: string | null): UiTask[] => {
  const needle = f.query.trim().replace(/^#/, "").toLowerCase();
  return tasks.filter((t) =>
    (projectId === null || t.project_id === projectId) &&
    (!f.status || t.status === f.status) &&
    (!f.assignee || (f.assignee === "unassigned" ? t.assignee === null : t.assignee === f.assignee)) &&
    (!needle || [t.id, t.title, t.description, t.assignee, t.last_update].some((v) => v?.toLowerCase().includes(needle))));
};

export const assignees = (tasks: UiTask[]): string[] =>
  [...new Set(tasks.map((t) => t.assignee).filter((a): a is string => a !== null))].sort();

export const cycle = <T,>(options: T[], current: T, step: 1 | -1 = 1): T => {
  const i = options.indexOf(current);
  return options[(i + step + options.length) % options.length] as T;
};

export const prNumber = (url: string) => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)\b/i.exec(url)?.[1];

export type Tone = "ok" | "danger" | "warn" | "review" | "muted";

export const prChip = (t: Pick<BoardTask, "artifacts">): { label: string; tone: Tone } | null => {
  const a = t.artifacts.findLast((x) => prNumber(x.url));
  if (!a) return null;
  const n = `#${prNumber(a.url)}`;
  const pr = a.pr;
  if (!pr) return { label: `PR ${n} …`, tone: "muted" };
  const open = pr.state === "open" || pr.state === "draft";
  const state = pr.state === "open" ? "Open" : pr.state === "draft" ? "Draft" : pr.state === "merged" ? "Merged" : "Closed";
  if (!open) return { label: `PR ${n} ${state}`, tone: pr.state === "merged" ? "ok" : pr.state === "closed" ? "danger" : "muted" };
  const c = pr.checks;
  const marks = [
    c.state === "failing" ? `✗${c.failed}` : c.state === "pending" ? `…${c.pending}` : c.state === "passing" ? "✓" : null,
    pr.review === "approved" ? "approved" : pr.review === "changes_requested" ? "changes" : pr.review === "review_required" ? "review?" : null,
    pr.mergeability === "conflicts" ? "conflict" : pr.mergeability === "blocked" ? "blocked" : null,
  ].filter(Boolean);
  const tone: Tone = c.state === "failing" || pr.mergeability === "conflicts" || pr.review === "changes_requested" ? "danger"
    : c.state === "pending" || pr.mergeability === "unknown" ? "review"
    : pr.mergeability === "blocked" || pr.review === "review_required" ? "warn"
    : c.state !== "none" || pr.review === "approved" ? "ok" : "review";
  return { label: [`PR ${n} ${state}`, ...marks].join(" "), tone };
};

export const ago = (iso: string, now = Date.now()): string => {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};

export const holder = (t: Pick<UiTask, "assignee" | "session" | "waiting">): string => {
  const who = t.assignee ? t.assignee.replace(/^human:/, "@").replace(/^agent:/, "⚙ ") : "unassigned";
  if (t.session && t.session.status !== "exited") return `${who} · ${t.session.agent} ${t.session.status}`;
  if (t.waiting) return `${who} · waiting for slot`;
  return who;
};

// Slides a window of `size` items over `total` so that `focus` stays visible.
export const scrollWindow = (total: number, size: number, focus: number, start: number): number => {
  if (size <= 0 || total <= size) return 0;
  if (focus < start) return focus;
  if (focus >= start + size) return focus - size + 1;
  return Math.min(start, total - size);
};

export interface Cursor { col: number; row: number }

export const move = (c: Cursor, key: "left" | "right" | "up" | "down" | "clamp", lengths: number[]): Cursor => {
  if (!lengths.length) return { col: 0, row: 0 };
  let col = c.col;
  if (key === "left") col = Math.max(0, col - 1);
  if (key === "right") col = Math.min(lengths.length - 1, col + 1);
  const last = Math.max(0, (lengths[col] ?? 0) - 1);
  let row = Math.min(c.row, last);
  if (key === "up") row = Math.max(0, row - 1);
  if (key === "down") row = Math.min(last, row + 1);
  return { col, row };
};

export const kindGlyph = (kind: string): string => ({
  created: "+", claimed: "▶", released: "◁", status: "→", update: "·", artifact: "⎘", artifact_removed: "⌫", needs_human: "?",
  poll: "⊞", answer: "✓", message: "✉", merge: "⇅", conflict: "!", manual_done: "✓",
}[kind] ?? "·");

export const usesColor = (env: NodeJS.ProcessEnv = process.env): boolean => !("NO_COLOR" in env && env.NO_COLOR !== "");
