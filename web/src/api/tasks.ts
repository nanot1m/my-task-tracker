import { begin, type Patch } from "../board/optimistic";
import { showToast } from "../toast";
import type { ConversationItem, Poll, Run } from "../types";

export const request = async (path: string, body: object = {}): Promise<{ error: string | null; data: Record<string, unknown> }> => {
  try {
    const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (r.ok) return { error: null, data };
    return { error: typeof data.error === "string" ? data.error : `${r.status} ${r.statusText}`, data };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), data: {} };
  }
};
export const post = (path: string, body: object = {}) => request(path, body).then((r) => r.error);

// A parent moved between Backlog and Todo takes its subtasks along; Undo puts each card back without cascading again.
const announceMove = (id: string, data: Record<string, unknown>) => {
  const moved = Array.isArray(data.moved) ? (data.moved as string[]) : [];
  if (!moved.length || (data.status !== "todo" && data.status !== "backlog")) return;
  const previous = data.status === "todo" ? "backlog" : "todo";
  showToast({
    text: `Moved parent and ${moved.length} subtask${moved.length === 1 ? "" : "s"}`,
    undo: () => { for (const target of [id, ...moved]) post(`/api/tasks/${target}/status`, { status: previous, cascade: false }); },
  });
};
const VERBS: Record<string, string> = { status: "move the task", move: "move the task", claim: "take the task", unassign: "unassign the task", "auto-merge": "change auto-merge", "agent-model": "change the agent", launch: "start the agent" };
export const task = (id: string, action: string, body: object = {}, patch?: Patch) => {
  const op = begin(id, patch);
  return request(`/api/tasks/${id}/${action}`, body).then(({ error, data }) => {
    if (error) { op.rollback(); showToast({ text: `Could not ${VERBS[action] ?? action.replace(/-/g, " ")}: ${error}` }); return; }
    op.settle();
    if (action === "status" || action === "move") announceMove(id, data);
  });
};

export const createTask = (body: object) => post("/api/tasks", body);

export const workflowStep = (id: string, action: "skip" | "retry") => post(`/api/tasks/${id}/workflow-step`, { action });

export const removeTask = (id: string) => fetch(`/api/tasks/${id}`, { method: "DELETE" });

export const fetchConversation = (id: string) => fetch(`/api/tasks/${id}/conversation`);

export const removeQueued = (id: string, messageId: string) => fetch(`/api/tasks/${id}/queue/${messageId}`, { method: "DELETE" });

export const fetchActivity = (id: string) => fetch("/api/tasks/" + id + "/activity");
export type Activity = { items: ConversationItem[]; runs: Run[] };

export const pollAction = (pollId: string, path: string, body: object) =>
  fetch(`/api/polls/${pollId}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
export type PollResponse = { error?: string; poll?: Poll } & Partial<Poll>;

export const addArtifact = (id: string, url: string, label?: string) => request(`/api/tasks/${id}/artifact`, { url, label }).then((r) => r.error);
export const removeArtifact = (id: string, url: string) => request(`/api/tasks/${id}/remove-artifact`, { url }).then((r) => r.error);
export const artifactFileUrl = (id: string, path: string, download = false) => `/api/tasks/${id}/file?path=${encodeURIComponent(path)}${download ? "&download" : ""}`;
