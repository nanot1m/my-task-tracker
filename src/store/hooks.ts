import type { DatabaseSync } from "node:sqlite";
import { log, now } from "./db.js";
import type { Task } from "./types.js";
import type { TaskHook, HookTrigger } from "../hooks.js";
import type { Store } from "../store.js";

export interface HookTriggerRef { task: Task; trigger: HookTrigger; key: string }

const FAILED_SESSION = "s.status = 'exited' AND (s.exit_reason IN ('failed', 'startup_failed') OR (s.exit_code IS NOT NULL AND s.exit_code != 0))";

export class HookStore {
  constructor(private db: DatabaseSync, private store: Store) {}

  // Hooks added after a task closed must not fire for that closing: its current signal is marked as already handled.
  setHooks(actor: string, id: string, hooks: TaskHook[]): Task {
    const task = this.store.get(id);
    this.db.prepare("UPDATE tasks SET hooks = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(hooks), now(), id);
    if (task.status === "done" || task.status === "cancelled") for (const t of this.pendingHookTriggers(id)) this.claimHookRun(t.key);
    log(this.db, id, actor, "update", hooks.length ? `hooks: ${hooks.map((h) => `on ${h.on} ${h.action}${h.target ? ` ${h.target}` : ""}`).join(", ")}` : "hooks cleared");
    return this.store.get(id);
  }

  claimHookRun(key: string): boolean {
    return this.db.prepare("INSERT OR IGNORE INTO hook_runs (key, created_at) VALUES (?, ?)").run(key, now()).changes === 1;
  }

  logHook(taskId: string, body: string): void {
    log(this.db, taskId, "system", "hook", body);
  }

  pendingHookTriggers(taskId?: string): HookTriggerRef[] {
    const only = taskId ? "AND t.id = ?" : "";
    const args = taskId ? [taskId] : [];
    const out: HookTriggerRef[] = [];
    const closed = this.db.prepare(`SELECT t.id, e.id AS event_id FROM tasks t JOIN events e ON e.task_id = t.id
      WHERE t.hooks != '[]' AND t.status IN ('done', 'cancelled') ${only}
        AND e.id = (SELECT MAX(id) FROM events WHERE task_id = t.id AND kind IN ('status', 'manual_done'))
        AND NOT EXISTS (SELECT 1 FROM hook_runs WHERE key = 'event:' || e.id)`).all(...args) as unknown as { id: string; event_id: number }[];
    for (const r of closed) {
      const task = this.store.get(r.id);
      out.push({ task, trigger: task.status as HookTrigger, key: `event:${r.event_id}` });
    }
    const failed = this.db.prepare(`SELECT t.id, s.id AS session_id FROM tasks t JOIN sessions s ON s.task_id = t.id
      WHERE t.hooks LIKE '%"failed"%' AND t.status NOT IN ('done', 'cancelled') ${only} AND ${FAILED_SESSION}
        AND NOT EXISTS (SELECT 1 FROM hook_runs WHERE key = 'session:' || s.id)`).all(...args) as unknown as { id: string; session_id: string }[];
    for (const r of failed) out.push({ task: this.store.get(r.id), trigger: "failed", key: `session:${r.session_id}` });
    const runs = this.db.prepare(`SELECT t.id, r.id AS run_id FROM tasks t JOIN workflow_runs r ON r.task_id = t.id
      WHERE t.hooks LIKE '%"failed"%' AND t.status NOT IN ('done', 'cancelled') ${only} AND r.status = 'failed'
        AND NOT EXISTS (SELECT 1 FROM hook_runs WHERE key = 'run:' || r.id)`).all(...args) as unknown as { id: string; run_id: string }[];
    for (const r of runs) out.push({ task: this.store.get(r.id), trigger: "failed", key: `run:${r.run_id}` });
    return out;
  }
}
