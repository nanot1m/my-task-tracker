import { AGENTS, type Agent, type BoardTask, type Project, type Status } from "../store.js";

export const CLAUDE_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];

export const COLUMN_ORDER: Status[] = ["backlog", "todo", "in_progress", "in_review", "blocked", "done"];

export type ActionId =
  | "run" | "stop" | "take" | "unassign" | "ready" | "backlog" | "done" | "merge" | "resolve" | "cancel" | "reopen" | "delete"
  | "left" | "right" | "up" | "down" | "new" | "subtask" | "open";

export interface ActionDef { key: string; label: string; destructive?: boolean }

export const ACTIONS: Record<ActionId, ActionDef> = {
  run: { key: "R", label: "Run" },
  stop: { key: "X", label: "Stop", destructive: true },
  take: { key: "t", label: "Take" },
  unassign: { key: "u", label: "Unassign" },
  ready: { key: "m", label: "Ready" },
  backlog: { key: "m", label: "Back to backlog" },
  done: { key: "d", label: "Done" },
  merge: { key: "M", label: "Merge PR", destructive: true },
  resolve: { key: "v", label: "Resolve conflicts" },
  cancel: { key: "x", label: "Cancel", destructive: true },
  reopen: { key: "o", label: "Reopen" },
  delete: { key: "D", label: "Delete", destructive: true },
  left: { key: "<", label: "Move left" },
  right: { key: ">", label: "Move right" },
  up: { key: "K", label: "Reorder up" },
  down: { key: "J", label: "Reorder down" },
  new: { key: "n", label: "New task" },
  subtask: { key: "N", label: "New subtask" },
  open: { key: "e", label: "Open in editor" },
};

export const prNumber = (url: string) => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)\b/i.exec(url)?.[1];
export const latestPr = (t: Pick<BoardTask, "artifacts">) => t.artifacts.findLast((a) => prNumber(a.url));
export const isLive = (t: Pick<BoardTask, "session">) => t.session !== null && t.session.status !== "exited";

export interface Column { tasks: BoardTask[]; index: number }

// Mirrors the web board's TaskActions/TaskMenu so both UIs offer the same operations.
export const availableActions = (t: BoardTask | null, column?: Column): ActionId[] => {
  const out: ActionId[] = ["new"];
  if (!t) return out;
  out.push("subtask");
  const live = isLive(t);
  const closed = t.status === "done" || t.status === "cancelled";
  const pr = latestPr(t);
  const canMerge = pr !== undefined && pr.pr?.state !== "closed" && pr.pr?.state !== "merged";
  const human = t.assignee?.startsWith("human:") ?? false;
  if (live) out.push("stop");
  if (!live && (t.status !== "done" || pr?.conflicts) && t.status !== "cancelled") out.push(t.status === "done" ? "resolve" : "run");
  if (canMerge && pr.conflicts && !live && t.status !== "done" && t.status !== "cancelled") out.push("resolve");
  if (!live && t.status === "backlog") out.push("ready");
  if (!live && t.status === "todo" && !human) out.push("backlog");
  if ((t.status === "backlog" || t.status === "todo") && !t.assignee) out.push("take");
  if (!live && t.assignee && !closed) out.push("unassign");
  if (t.status === "in_review" && canMerge) out.push("merge");
  if (!closed) out.push("done", "cancel");
  if (closed) out.push("reopen");
  if (!live) out.push("delete");
  if (!closed) {
    const i = COLUMN_ORDER.indexOf(t.status);
    if (i > 0) out.push("left");
    if (i >= 0 && i < COLUMN_ORDER.length - 1) out.push("right");
  }
  if (column) {
    if (column.index > 0) out.push("up");
    if (column.index < column.tasks.length - 1) out.push("down");
  }
  if (t.project_id) out.push("open");
  return [...new Set(out)];
};

export const actionForKey = (key: string, available: ActionId[]): ActionId | null =>
  available.find((id) => ACTIONS[id].key === key) ?? null;

// Mirrors the store's cascade: a parent moving between Backlog and Todo takes along subtasks in the same column not held by a person.
export const movingWith = (t: Pick<BoardTask, "id" | "status">, all: BoardTask[]): BoardTask[] => {
  if (t.status !== "backlog" && t.status !== "todo") return [];
  return all.filter((c) => c.parent_id === t.id && c.status === t.status && !c.assignee?.startsWith("human:"))
    .flatMap((c) => [c, ...movingWith(c, all)]);
};

export const actionLabel = (id: ActionId, moving = 0): string => {
  const { label } = ACTIONS[id];
  if (!moving || (id !== "ready" && id !== "backlog")) return label;
  return id === "ready" ? `${label} (+${moving} subtask${moving === 1 ? "" : "s"})` : `${label} (+${moving})`;
};

export const helpBar = (available: ActionId[], moving = 0): string => {
  const seen = new Set<string>();
  const items: string[] = [];
  for (const id of available) {
    const { key } = ACTIONS[id];
    const label = actionLabel(id, moving);
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(`${key} ${label}`);
  }
  return items.join("  ");
};

export const confirmMessage = (action: ActionId, t: BoardTask): string | null => {
  const pr = latestPr(t);
  switch (action) {
    case "stop": return `Stop the ${t.session?.agent ?? "agent"} session on ${t.id}?`;
    case "cancel": return `Cancel task ${t.id} "${t.title}"?`;
    case "delete": return `Delete task ${t.id} "${t.title}" with its subtasks and history? This cannot be undone.`;
    case "merge": return pr ? `Squash-merge ${pr.url.replace(/^https:\/\/github\.com\//, "")} and delete its branch?` : null;
    case "done":
    case "right":
      if (action === "right" && COLUMN_ORDER[COLUMN_ORDER.indexOf(t.status) + 1] !== "done") return null;
      if (t.status === "in_review" && pr && pr.pr?.state !== "merged" && (pr.pr?.state !== "closed" || pr.pr.error)) {
        return `Finish ${t.id} without merging PR #${prNumber(pr.url)}? The PR stays open.`;
      }
      return null;
    default: return null;
  }
};

export type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; statusText: string; json: () => Promise<unknown>; text: () => Promise<string> }>;

export class ApiError extends Error {}

export class Mutations {
  constructor(private server: string, private fetchImpl: Fetch = fetch as unknown as Fetch) {}

  async post<T = unknown>(path: string, body: object = {}, method = "POST"): Promise<T> {
    let r;
    try {
      r = await this.fetchImpl(`${this.server}${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    } catch (e) {
      throw new ApiError(e instanceof Error ? e.message : String(e));
    }
    if (!r.ok) {
      const d = (await r.json().catch(() => ({}))) as { error?: string };
      throw new ApiError(d.error ?? `${r.status} ${r.statusText}`);
    }
    return r.json() as Promise<T>;
  }

  task = (id: string, action: string, body: object = {}) => this.post(`/api/tasks/${encodeURIComponent(id)}/${action}`, body);
  delete = (id: string) => this.post(`/api/tasks/${encodeURIComponent(id)}`, {}, "DELETE");
  session = (id: string, action: "pause" | "resume" | "stop") => this.post(`/api/sessions/${encodeURIComponent(id)}/${action}`);
  create = (input: { title: string; description?: string; project?: string; parent_id?: string; status?: "backlog" | "todo" }) => this.post<BoardTask>("/api/tasks", input);
  codexModels = async (): Promise<string[]> => {
    try {
      const r = await this.fetchImpl(`${this.server}/api/codex-models`);
      const d = r.ok ? await r.json() : [];
      return Array.isArray(d) && d.every((x) => typeof x === "string") ? d : [];
    } catch { return []; }
  };
}

export interface LaunchChoice { agent: Agent; model: string }

export const modelsFor = (agent: Agent, codexModels: string[]): string[] => ["", ...(agent === "claude" ? CLAUDE_MODELS : codexModels)];

export const cycleAgent = (c: LaunchChoice): LaunchChoice => ({ agent: AGENTS[(AGENTS.indexOf(c.agent) + 1) % AGENTS.length]!, model: "" });

export const cycleModel = (c: LaunchChoice, codexModels: string[], step: 1 | -1 = 1): LaunchChoice => {
  const ids = modelsFor(c.agent, codexModels);
  const i = ids.indexOf(c.model);
  return { ...c, model: ids[(i + step + ids.length) % ids.length] ?? "" };
};

export const launchLabel = (c: LaunchChoice) => `${c.agent === "claude" ? "Claude Code" : "Codex"} · ${c.model || "default"}`;

// Returns the id to place the task before, null for the end of the column, undefined when it cannot move.
export const reorderTarget = (column: Column, dir: "up" | "down"): string | null | undefined => {
  const { tasks, index } = column;
  if (dir === "up") return index > 0 ? tasks[index - 1]!.id : undefined;
  if (index >= tasks.length - 1) return undefined;
  return tasks[index + 2]?.id ?? null;
};

export interface Perform { action: ActionId; task: BoardTask; column?: Column; launch?: LaunchChoice }

export const perform = async (api: Mutations, { action, task: t, column, launch }: Perform): Promise<void> => {
  const status = (s: Status) => api.task(t.id, "status", { status: s });
  switch (action) {
    case "run": case "resolve": {
      const body = { agent: launch?.agent ?? "claude", model: launch?.model || undefined };
      await api.task(t.id, action === "resolve" || t.status === "done" ? "resolve" : "launch", body);
      return;
    }
    case "stop": await api.task(t.id, "stop"); return;
    case "take": await api.task(t.id, "claim"); return;
    case "unassign": await api.task(t.id, "unassign"); return;
    case "ready": await status("todo"); return;
    case "backlog": await status("backlog"); return;
    case "done": await status("done"); return;
    case "cancel": await status("cancelled"); return;
    case "reopen": await status("backlog"); return;
    case "merge": await api.task(t.id, "merge"); return;
    case "delete": await api.delete(t.id); return;
    case "open": await api.task(t.id, "open"); return;
    case "left": case "right": {
      const next = COLUMN_ORDER[COLUMN_ORDER.indexOf(t.status) + (action === "left" ? -1 : 1)];
      if (!next) return;
      if (next === "done") { await status("done"); return; }
      await api.task(t.id, "move", { status: next, before: null });
      return;
    }
    case "up": case "down": {
      if (!column) return;
      const before = reorderTarget(column, action);
      if (before === undefined) return;
      await api.task(t.id, "move", { before });
      return;
    }
    case "new": case "subtask": return;
  }
};

export interface CreateForm { title: string; description: string; parent_id: string | null; project: string | null; ready: boolean; field: "title" | "description" }

export const emptyForm = (parent: BoardTask | null, project: Project | null): CreateForm => ({
  title: "", description: "", parent_id: parent?.id ?? null, project: parent?.project_id ?? project?.id ?? null, ready: false, field: "title",
});

export const submitForm = async (api: Mutations, f: CreateForm, projects: Project[]): Promise<BoardTask> => {
  const title = f.title.trim();
  if (!title) throw new ApiError("Enter a title.");
  if (!f.parent_id && !f.project && projects.length > 1) throw new ApiError("Pick a project.");
  return api.create({
    title,
    description: f.description.trim() || undefined,
    parent_id: f.parent_id ?? undefined,
    project: f.parent_id ? undefined : f.project ?? projects[0]?.id,
    status: f.ready ? "todo" : "backlog",
  });
};

export const cycleProject = (f: CreateForm, projects: Project[]): CreateForm => {
  if (f.parent_id || !projects.length) return f;
  const i = projects.findIndex((p) => p.id === f.project);
  return { ...f, project: projects[(i + 1) % projects.length]!.id };
};
