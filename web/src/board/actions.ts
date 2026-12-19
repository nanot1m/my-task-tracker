import { removeTask, task } from "../api/tasks";
import { taskIdFromPath } from "../routes";
import type { Task } from "../types";
import { prNumber, unmergedPr } from "./pr";

export function markDone(t: Task) {
  const pr = unmergedPr(t);
  if (pr && !confirm(`Finish the task without merging PR #${prNumber(pr.url)}? This leaves the PR unchanged. Cancel to keep the task in review.`)) return;
  return task(t.id, "status", { status: "done" }, { status: "done" });
}

export async function deleteTask(t: Task) {
  if (!confirm(`Delete "${t.title}"? Its subtasks, history and session records are removed too. This cannot be undone.`)) return;
  const r = await removeTask(t.id);
  if (!r.ok) { alert(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `${r.status} ${r.statusText}`); return; }
  if (taskIdFromPath(location.pathname) === t.id) { history.pushState(null, "", "/"); dispatchEvent(new PopStateEvent("popstate")); }
}
