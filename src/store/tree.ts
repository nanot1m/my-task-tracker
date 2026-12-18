import type { DatabaseSync } from "node:sqlite";
import { log, transaction } from "./db.js";
import { StoreError } from "./types.js";
import type { Task } from "./types.js";
import type { Store } from "../store.js";

export class TaskTree {
  constructor(private db: DatabaseSync, private store: Store) {}

  ready(id: string): boolean {
    return this.unmetDependencies(id).length === 0;
  }

  unmetDependencies(id: string): string[] {
    return (this.db.prepare(`SELECT t.id FROM task_dependencies d JOIN tasks t ON t.id = d.prerequisite
      WHERE d.task_id = ? AND t.status != 'done' ORDER BY t.created_at`).all(id) as { id: string }[]).map((r) => r.id);
  }

  dependencies(id: string): string[] {
    return (this.db.prepare(`SELECT t.id FROM task_dependencies d JOIN tasks t ON t.id = d.prerequisite
      WHERE d.task_id = ? ORDER BY t.position, t.created_at`).all(id) as { id: string }[]).map((r) => r.id);
  }

  setDependencies(actor: string, id: string, dependsOn: string[]): Task {
    const task = this.store.get(id);
    if (!Array.isArray(dependsOn) || dependsOn.some((d) => typeof d !== "string")) throw new StoreError("depends_on must be an array of task IDs");
    const wanted = [...new Set(dependsOn)];
    for (const dependency of wanted) {
      if (dependency === id) throw new StoreError("a task cannot depend on itself");
      this.store.get(dependency);
      for (let ancestor = task.parent_id; ancestor; ancestor = this.store.get(ancestor).parent_id)
        if (ancestor === dependency) throw new StoreError("cannot depend on an ancestor");
      if (this.dependsOn(dependency, id)) throw new StoreError(`#${dependency} already runs after #${id}`);
    }
    transaction(this.db, () => {
      const before = this.dependencies(id);
      this.db.prepare("DELETE FROM task_dependencies WHERE task_id = ?").run(id);
      for (const dependency of wanted) this.db.prepare("INSERT INTO task_dependencies VALUES (?, ?)").run(id, dependency);
      const after = this.dependencies(id);
      if (before.join() !== after.join()) log(this.db, id, actor, "update", after.length ? `runs after ${after.map((d) => "#" + d).join(", ")}` : "runs in any order");
    });
    return this.store.get(id);
  }

  private dependsOn(id: string, target: string, seen = new Set<string>()): boolean {
    if (seen.has(id)) return false;
    seen.add(id);
    return this.dependencies(id).some((d) => d === target || this.dependsOn(d, target, seen));
  }

  unfinishedChildren(id: string): Task[] {
    return this.store.list({ parent_id: id }).filter((c) => c.status !== "done" && c.status !== "cancelled");
  }

  rootOf(id: string): string {
    let t = this.store.get(id);
    while (t.parent_id) t = this.store.get(t.parent_id);
    return t.id;
  }

  // Parent first, so callers can report the root and its subtasks separately.
  subtree(id: string): Task[] {
    const root = this.store.get(id);
    const out: Task[] = [root];
    for (let i = 0; i < out.length; i++) out.push(...this.store.list({ parent_id: out[i]!.id }));
    return out;
  }

  assertDeletable(id: string): Task[] {
    const tasks = this.subtree(id);
    const ids = new Set(tasks.map((t) => t.id));
    const live = this.store.activeSessions().find((s) => ids.has(s.task_id));
    if (live) {
      const where = live.task_id === id ? "" : ` on subtask ${live.task_id}`;
      throw new StoreError(`task ${id} has a running session (${live.id}${where}); stop it first`);
    }
    return tasks;
  }

  // Deleting removes the whole subtree with its history; running sessions must be stopped first.
  delete(actor: string, id: string, notes: string[] = []): { deleted: string[] } {
    return transaction(this.db, () => {
      const tasks = this.assertDeletable(id);
      const ids = tasks.map((t) => t.id);
      const marks = ids.map(() => "?").join(", ");
      this.db.prepare(`UPDATE sessions SET parent_id = NULL WHERE parent_id IN (SELECT id FROM sessions WHERE task_id IN (${marks}))`).run(...ids);
      const del = (sql: string, args = ids) => this.db.prepare(`DELETE FROM ${sql.replaceAll("%", marks)}`).run(...args);
      del("poll_votes WHERE poll_id IN (SELECT id FROM polls WHERE task_id IN (%))");
      del("polls WHERE task_id IN (%)");
      del("sessions WHERE task_id IN (%)");
      del("scheduling WHERE task_id IN (%)");
      const dependents = (this.db.prepare(`SELECT DISTINCT task_id FROM task_dependencies WHERE prerequisite IN (${marks}) AND task_id NOT IN (${marks})`).all(...ids, ...ids) as { task_id: string }[]).map((r) => r.task_id);
      del("task_dependencies WHERE task_id IN (%) OR prerequisite IN (%)", [...ids, ...ids]);
      for (const dependent of dependents) {
        const rest = this.dependencies(dependent);
        log(this.db, dependent, actor, "update", rest.length ? `runs after ${rest.map((d) => "#" + d).join(", ")}` : "runs in any order");
      }
      del("events WHERE task_id IN (%)");
      del("tasks WHERE id IN (%)");
      const [root, ...children] = tasks as [Task, ...Task[]];
      if (root.project_id) {
        const body = [`deleted task ${root.id} "${root.title}"`, children.length ? `with ${children.length} subtask${children.length === 1 ? "" : "s"}: ${children.map((c) => c.id).join(", ")}` : "", ...notes].filter(Boolean).join("; ");
        this.store.logGitAction(root.project_id, actor, "delete-task", body, true);
      }
      return { deleted: ids };
    });
  }

  tree(rootId?: string): (Task & { children: Task[] })[] {
    const all = this.store.list();
    const byParent = new Map<string | null, Task[]>();
    for (const t of all) {
      const list = byParent.get(t.parent_id) ?? [];
      list.push(t);
      byParent.set(t.parent_id, list);
    }
    const build = (parent: string | null): (Task & { children: Task[] })[] =>
      (byParent.get(parent) ?? []).map((t) => ({ ...t, children: build(t.id) }));
    return rootId ? [{ ...this.store.get(rootId), children: build(rootId) }] : build(null);
  }
}
