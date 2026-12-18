import type { Task } from "../types";

export interface Box { left: number; top: number; right: number; bottom: number }

export const boxFrom = (a: { x: number; y: number }, b: { x: number; y: number }): Box => ({
  left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), right: Math.max(a.x, b.x), bottom: Math.max(a.y, b.y),
});

export const intersects = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

export function marqueeSelect(cards: { id: string; rect: Box }[], box: Box, base: Iterable<string> = []): Set<string> {
  const next = new Set(base);
  for (const card of cards) if (intersects(card.rect, box)) next.add(card.id);
  return next;
}

export function toggleOne(selection: Iterable<string>, id: string): Set<string> {
  const next = new Set(selection);
  if (next.has(id)) next.delete(id); else next.add(id);
  return next;
}

// Range selection stays inside one column: `order` is the column's card order, so a target outside it falls back to a single pick.
export function rangeSelect(order: string[], anchor: string | null, target: string, base: Iterable<string> = []): Set<string> {
  const a = anchor ? order.indexOf(anchor) : -1;
  const b = order.indexOf(target);
  if (a < 0 || b < 0) return new Set([...base, target]);
  const [from, to] = a < b ? [a, b] : [b, a];
  return new Set([...base, ...order.slice(from, to + 1)]);
}

export function extendByArrow(order: string[], anchor: string | null, focused: string, direction: -1 | 1): { selection: Set<string>; focus: string } | null {
  const i = order.indexOf(focused);
  const next = order[i + direction];
  if (i < 0 || !next) return null;
  return { selection: rangeSelect(order, anchor ?? focused, next), focus: next };
}

export type BulkStep = { id: string; action: "move" | "status" | "claim" | "launch" | "unassign"; body: object };

export function bulkMovePlan(tasks: Pick<Task, "id" | "status">[], status: Task["status"], before: string | null = null): BulkStep[] {
  if (status === "done") return bulkStatusPlan(tasks, status);
  return tasks.filter(t => t.status !== status).map(t => ({ id: t.id, action: "move", body: { status, before } }));
}

export function bulkStatusPlan(tasks: Pick<Task, "id" | "status">[], status: Task["status"]): BulkStep[] {
  return tasks.filter(t => t.status !== status).map(t => ({ id: t.id, action: "status", body: { status } }));
}

export const readyCandidates = <T extends Pick<Task, "id" | "status" | "assignee">>(tasks: T[]) =>
  tasks.filter(t => t.status === "backlog");
export const backlogCandidates = <T extends Pick<Task, "id" | "status" | "assignee">>(tasks: T[]) =>
  tasks.filter(t => t.status === "todo" && !t.assignee?.startsWith("human:"));
export const takeCandidates = <T extends Pick<Task, "id" | "status" | "assignee">>(tasks: T[]) =>
  tasks.filter(t => (t.status === "backlog" || t.status === "todo") && !t.assignee);
export const cancelCandidates = <T extends Pick<Task, "id" | "status">>(tasks: T[]) =>
  tasks.filter(t => t.status !== "done" && t.status !== "cancelled");
export const runCandidates = <T extends Pick<Task, "id" | "status" | "session">>(tasks: T[]) =>
  tasks.filter(t => t.status !== "done" && t.status !== "cancelled" && (!t.session || t.session.status === "exited"));
export const deleteCandidates = <T extends Pick<Task, "id" | "parent_id" | "session">>(tasks: T[]) => {
  const ids = new Set(tasks.map(t => t.id));
  return tasks.filter(t => (!t.session || t.session.status === "exited") && !(t.parent_id && ids.has(t.parent_id)));
};
