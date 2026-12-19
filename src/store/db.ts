import type { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import type { EventKind, Project, Task } from "./types.js";

export const now = () => new Date().toISOString();
export const newId = () => randomBytes(3).toString("hex");

export type ProjectRow = Omit<Project, "auto_merge" | "auto_resolve" | "reserve_chat_slot" | "auto_update_main"> & { auto_merge: number; auto_resolve: number; reserve_chat_slot: number; auto_update_main: number };
export const hydrateProject = (r: ProjectRow): Project => ({ ...r, auto_merge: r.auto_merge === 1, auto_resolve: r.auto_resolve === 1, reserve_chat_slot: r.reserve_chat_slot === 1, auto_update_main: r.auto_update_main === 1 });
export type TaskRow = Omit<Task, "auto_merge" | "hooks"> & { auto_merge: number | null; hooks: string };
export const hydrateTask = (r: TaskRow): Task => ({ ...r, auto_merge: r.auto_merge === null ? null : r.auto_merge === 1, hooks: JSON.parse(r.hooks) as Task["hooks"] });

export function log(db: DatabaseSync, taskId: string, actor: string, kind: EventKind, body: string): number {
  return Number(db.prepare("INSERT INTO events (task_id, actor, kind, body, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(taskId, actor, kind, body, now()).lastInsertRowid);
}

export function transaction<T>(db: DatabaseSync, write: () => T): T {
  if (db.isTransaction) return write();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = write();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}
