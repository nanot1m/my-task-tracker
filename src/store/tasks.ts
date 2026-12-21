import type { DatabaseSync } from "node:sqlite";
import { TaskRow, hydrateTask, log, newId, now, transaction } from "./db.js";
import { MAX_DEPTH, STATUSES, StoreError, TASK_TYPES } from "./types.js";
import type { Agent, CreateInput, Event, InitialStatus, Status, Task } from "./types.js";
import type { Store } from "../store.js";
import { validateHooks } from "../hooks.js";

export class TaskStore {
  constructor(private db: DatabaseSync, private store: Store) {}

  get(id: string): Task {
    const row = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as unknown as TaskRow | undefined;
    if (!row) throw new StoreError(`task ${id} not found`);
    return hydrateTask(row);
  }

  // Task setting first, then the project toggle; tasks without a project never auto-merge.
  autoMerge(task: Task): boolean {
    if (task.auto_merge !== null) return task.auto_merge;
    return task.project_id ? this.store.getProject(task.project_id).auto_merge : false;
  }

  agentModel(task: Task): { agent: Agent | null; model: string | null } {
    for (let t: Task | null = task; t; t = t.parent_id ? this.get(t.parent_id) : null) {
      if (t.agent) return { agent: t.agent, model: t.model };
    }
    return { agent: null, model: null };
  }

  // With subtasks, descendants lose their own choice so they follow the parent's.
  setAgentModel(actor: string, id: string, agent: Agent | null, model: string | null, subtasks = false): Task {
    this.get(id);
    return transaction(this.db, () => {
      const ts = now();
      this.db.prepare("UPDATE tasks SET agent = ?, model = ?, updated_at = ? WHERE id = ?").run(agent, agent ? model : null, ts, id);
      const label = agent ? `${agent} · ${model || "default"}` : "inherited";
      log(this.db, id, actor, "update", `agent ${label}${subtasks ? " for all subtasks" : ""}`);
      if (subtasks) {
        const ids = this.store.subtree(id).slice(1).map((t) => t.id);
        if (ids.length) this.db.prepare(`UPDATE tasks SET agent = NULL, model = NULL, updated_at = ? WHERE id IN (${ids.map(() => "?").join(",")})`).run(ts, ...ids);
      }
      return this.get(id);
    });
  }

  setTaskAutoMerge(actor: string, id: string, on: boolean): Task {
    this.get(id);
    this.db.prepare("UPDATE tasks SET auto_merge = ?, updated_at = ? WHERE id = ?").run(on ? 1 : 0, now(), id);
    log(this.db, id, actor, "update", `auto-merge ${on ? "on" : "off"}`);
    return this.get(id);
  }

  list(filter: { status?: Status; assignee?: string; parent_id?: string | null; project_id?: string } = {}): Task[] {
    const where: string[] = [];
    const args: (string | null)[] = [];
    if (filter.status) { where.push("status = ?"); args.push(filter.status); }
    if (filter.project_id) { where.push("project_id = ?"); args.push(filter.project_id); }
    if (filter.assignee) { where.push("assignee = ?"); args.push(filter.assignee); }
    if (filter.parent_id !== undefined) {
      if (filter.parent_id === null) where.push("parent_id IS NULL");
      else { where.push("parent_id = ?"); args.push(filter.parent_id); }
    }
    const sql = `SELECT * FROM tasks ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY position, created_at`;
    return (this.db.prepare(sql).all(...args) as unknown as TaskRow[]).map(hydrateTask);
  }

  // Imported tasks of a project keyed by source_id; pass ids to look up a subset.
  bySource(projectId: string, sourceIds?: string[]): Map<string, Task> {
    if (sourceIds && !sourceIds.length) return new Map();
    const extra = sourceIds ? ` AND source_id IN (${sourceIds.map(() => "?").join(",")})` : "";
    const rows = this.db.prepare(`SELECT * FROM tasks WHERE project_id = ? AND source_id IS NOT NULL${extra} ORDER BY created_at`).all(projectId, ...(sourceIds ?? [])) as unknown as TaskRow[];
    return new Map(rows.map((r) => [r.source_id!, hydrateTask(r)]));
  }

  events(taskId: string): Event[] {
    this.get(taskId);
    return this.db.prepare("SELECT * FROM events WHERE task_id = ? ORDER BY id").all(taskId) as unknown as Event[];
  }

  eventsAfter(id: number): Event[] {
    return this.db.prepare("SELECT * FROM events WHERE id > ? ORDER BY id").all(id) as unknown as Event[];
  }

  lastEventId(): number {
    return Number((this.db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM events").get() as { id: number }).id);
  }

  create(actor: string, input: CreateInput): Task {
    const title = input.title.trim();
    if (!title) throw new StoreError("title is required");
    let depth = 0;
    let projectId: string | null = input.project ? this.store.resolveProject(input.project).id : null;
    if (input.parent_id) {
      const parent = this.get(input.parent_id);
      depth = parent.depth + 1;
      if (depth > MAX_DEPTH) throw new StoreError(`max task depth ${MAX_DEPTH} exceeded`);
      projectId ??= parent.project_id;
    } else if (!projectId) {
      const all = this.store.projects();
      if (all.length === 1) projectId = all[0]!.id;
      else if (all.length > 1) throw new StoreError(`project is required; known: ${all.map((x) => x.name).join(", ")}`);
    }
    if (input.depends_on !== undefined && (!Array.isArray(input.depends_on) || input.depends_on.some(id => typeof id !== "string")))
      throw new StoreError("depends_on must be an array of task IDs");
    const dependencies = new Set(input.depends_on);
    for (const dependency of dependencies) {
      this.get(dependency);
      for (let ancestor = input.parent_id; ancestor; ancestor = this.get(ancestor).parent_id)
        if (ancestor === dependency) throw new StoreError("cannot depend on an ancestor");
    }
    const status: InitialStatus = input.status ?? "backlog";
    if (status !== "backlog" && status !== "todo") throw new StoreError("a new task starts in backlog or todo");
    const id = newId();
    const ts = now();
    const autoMerge = input.auto_merge ?? (projectId ? this.store.getProject(projectId).auto_merge : null);
    const hooks = input.hooks === undefined ? [] : validateHooks(input.hooks);
    const type = input.type ?? "task";
    if (!TASK_TYPES.includes(type)) throw new StoreError(`type must be ${TASK_TYPES.join(" or ")}`);
    if (input.source_id && projectId && this.bySource(projectId, [input.source_id]).size) throw new StoreError(`${input.source_id} is already imported`);
    transaction(this.db, () => {
      this.db.prepare(
        `INSERT INTO tasks (id, title, description, type, source_url, source_id, status, project_id, parent_id, depth, created_by, assignee, position, auto_merge, agent, model, hooks, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM tasks WHERE status = ?), ?, ?, ?, ?, ?, ?)`,
      ).run(id, title, input.description ?? "", type, input.source_url ?? null, input.source_id ?? null, status, projectId, input.parent_id ?? null, depth, actor, input.assignee ?? null, status, autoMerge === null ? null : autoMerge ? 1 : 0, input.agent ?? null, input.agent ? input.model ?? null : null, JSON.stringify(hooks), ts, ts);
      for (const dependency of dependencies)
        this.db.prepare("INSERT INTO task_dependencies VALUES (?, ?)").run(id, dependency);
      log(this.db, id, actor, "created", title);
      if (dependencies.size) log(this.db, id, actor, "update", `runs after ${[...dependencies].map((d) => "#" + d).join(", ")}`);
    });
    return this.get(id);
  }

  claim(actor: string, id: string): Task {
    const task = this.get(id);
    if (task.assignee && task.assignee !== actor) {
      throw new StoreError(`task ${id} is already assigned to ${task.assignee}`);
    }
    if (task.status === "done" || task.status === "cancelled") {
      throw new StoreError(`task ${id} is ${task.status}`);
    }
    this.assertChildrenFinished(id);
    this.db.prepare("UPDATE tasks SET assignee = ?, status = 'in_progress', updated_at = ? WHERE id = ?").run(actor, now(), id);
    log(this.db, id, actor, "claimed", "");
    return this.get(id);
  }

  release(actor: string, id: string): Task {
    const task = this.get(id);
    if (task.assignee !== actor) throw new StoreError(`task ${id} is not assigned to ${actor}`);
    this.db.prepare("UPDATE tasks SET assignee = NULL, status = 'backlog', updated_at = ? WHERE id = ?").run(now(), id);
    log(this.db, id, actor, "released", "");
    return this.get(id);
  }

  unassign(actor: string, id: string): Task {
    const task = this.get(id);
    if (!task.assignee) return task;
    const status: Status = task.status === "in_progress" ? "backlog" : task.status;
    this.db.prepare("UPDATE tasks SET assignee = NULL, status = ?, updated_at = ? WHERE id = ?").run(status, now(), id);
    log(this.db, id, actor, "released", `unassigned ${task.assignee}`);
    return this.get(id);
  }

  update(actor: string, id: string, message: string): Task {
    this.get(id);
    this.db.prepare("UPDATE tasks SET last_update = ?, updated_at = ? WHERE id = ?").run(message, now(), id);
    log(this.db, id, actor, "update", message);
    return this.get(id);
  }

  setStatus(actor: string, id: string, status: Status, message?: string, source?: "merge", cascade = true): Task & { moved?: string[] } {
    return transaction(this.db, () => {
      const task = this.get(id);
      if (status === "in_progress" && task.status !== "in_progress") this.assertChildrenFinished(id);
      if (actor.startsWith("agent:") && status === "in_review" && this.store.scheduling(id)?.attempted) {
        const pending = this.list({ parent_id: id }).find(child => child.status !== "done" || this.store.awaitingMerge(child.id));
        if (pending) throw new StoreError(`Child ${pending.id} still needs completion or PR merge before review`);
      }
      const manual = status === "done" && actor.startsWith("human:") && !source && !!this.store.pullRequest(id);
      if (manual) message ??= "Completed manually without changing the PR";
      this.db.prepare("UPDATE tasks SET status = ?, last_update = COALESCE(?, last_update), updated_at = ? WHERE id = ?")
        .run(status, message ?? null, now(), id);
      log(this.db, id, actor, manual ? "manual_done" : "status", message ? `${status}: ${message}` : status);
      if ((status === "done" || status === "cancelled") && task.parent_id) this.readyForVerification(task.parent_id);
      const moved = cascade ? this.moveChildrenWith(actor, id, task.status, status) : [];
      return moved.length ? { ...this.get(id), moved } : this.get(id);
    });
  }

  // Readying a parent readies the Backlog subtasks it waits on and parking it parks the Todo ones; finished,
  // running, reviewed or person-held subtasks keep their column. Dependency order is enforced at pickup time.
  private moveChildrenWith(actor: string, id: string, from: Status, to: Status): string[] {
    if (!((from === "backlog" && to === "todo") || (from === "todo" && to === "backlog"))) return [];
    const moved: string[] = [];
    for (const child of this.list({ parent_id: id })) {
      if (child.status !== from || child.assignee?.startsWith("human:")) continue;
      this.setStatus(actor, child.id, to, `with parent #${id}`, undefined, false);
      moved.push(child.id, ...this.moveChildrenWith(actor, child.id, from, to));
    }
    return moved;
  }

  // The last finished child makes its parent ready: a Backlog parent moves to Todo, keeping the options Run chose.
  private readyForVerification(id: string) {
    const parent = this.get(id);
    if (this.store.unfinishedChildren(id).length || (parent.status !== "backlog" && parent.status !== "todo")) return;
    if (parent.status === "todo") { this.update("system", id, "ready for verification"); return; }
    const entry = this.store.scheduling(id);
    this.setStatus("system", id, "todo", "ready for verification");
    if (entry && !entry.automatic) this.db.prepare("INSERT INTO scheduling(task_id, automatic, options) VALUES (?, 0, ?)").run(id, JSON.stringify(entry.options));
  }

  // Reorders skip the event log and updated_at so dragging cards around does not read as task activity.
  move(actor: string, id: string, target: { status?: Status; before?: string | null }, cascade = true): Task & { moved?: string[] } {
    return transaction(this.db, () => {
      const task = this.get(id);
      const status = target.status ?? task.status;
      if (!STATUSES.includes(status)) throw new StoreError(`invalid status ${String(status)}`);
      const moved = status !== task.status ? this.setStatus(actor, id, status, undefined, undefined, cascade).moved : undefined;
      const result = () => (moved ? { ...this.get(id), moved } : this.get(id));
      if (target.before === undefined && status === task.status) return result();
      const column = this.list({ status }).filter((t) => t.id !== id);
      const index = target.before == null ? column.length : column.findIndex((t) => t.id === target.before);
      if (index === -1) throw new StoreError(`task ${target.before} is not in ${status}`);
      const prev = column[index - 1]?.position ?? 0;
      const next = column[index]?.position;
      let position = next === undefined ? prev + 1 : (prev + next) / 2;
      if (next !== undefined && next - prev < 1e-6) {
        column.splice(index, 0, task);
        column.forEach((t, i) => this.db.prepare("UPDATE tasks SET position = ? WHERE id = ?").run(i + 1, t.id));
        position = index + 1;
      }
      this.db.prepare("UPDATE tasks SET position = ? WHERE id = ?").run(position, id);
      return result();
    });
  }

  // Returns the id of the message event so a queued message can be withdrawn with it.
  message(actor: string, id: string, text: string): number {
    this.get(id);
    const body = text.trim();
    if (!body) throw new StoreError("message is required");
    this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now(), id);
    return log(this.db, id, actor, "message", body);
  }

  deleteMessage(taskId: string, eventId: number): void {
    this.db.prepare("DELETE FROM events WHERE id = ? AND task_id = ? AND kind = 'message'").run(eventId, taskId);
  }

  needsHuman(actor: string, id: string, question: string): Task {
    this.get(id);
    this.db.prepare("UPDATE tasks SET status = 'blocked', last_update = ?, updated_at = ? WHERE id = ?").run(question, now(), id);
    log(this.db, id, actor, "needs_human", question);
    return this.get(id);
  }

  answer(actor: string, id: string, message: string): Task {
    const task = this.get(id);
    if (task.status !== "blocked") throw new StoreError(`task ${id} is not blocked`);
    const status: Status = task.assignee ? "in_progress" : "backlog";
    this.db.prepare("UPDATE tasks SET status = ?, last_update = ?, updated_at = ? WHERE id = ?").run(status, message, now(), id);
    log(this.db, id, actor, "answer", message);
    return this.get(id);
  }

  openQuestions(): Event[] {
    return this.db.prepare(
      `SELECT e.* FROM events e JOIN tasks t ON t.id = e.task_id
       WHERE e.kind = 'needs_human' AND t.status = 'blocked'
         AND e.id = (SELECT MAX(id) FROM events WHERE task_id = t.id AND kind = 'needs_human')
       ORDER BY e.id`,
    ).all() as unknown as Event[];
  }

  // A parent is only worked on, by a person or a verification agent, after every subtask has finished.
  private assertChildrenFinished(id: string) {
    const pending = this.store.unfinishedChildren(id);
    if (pending.length) throw new StoreError(`task ${id} has unfinished subtasks: ${pending.map((c) => `#${c.id} "${c.title}"`).join(", ")}`);
  }
}
