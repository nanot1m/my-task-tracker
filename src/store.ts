import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const STATUSES = ["todo", "in_progress", "blocked", "done", "cancelled"] as const;
export type Status = (typeof STATUSES)[number];

export const EVENT_KINDS = ["created", "claimed", "released", "status", "update", "artifact", "needs_human", "answer"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const MAX_DEPTH = 4;

export interface Task {
  id: string;
  title: string;
  description: string;
  status: Status;
  parent_id: string | null;
  depth: number;
  created_by: string;
  assignee: string | null;
  last_update: string | null;
  created_at: string;
  updated_at: string;
}

export interface Event {
  id: number;
  task_id: string;
  actor: string;
  kind: EventKind;
  body: string;
  created_at: string;
}

export interface CreateInput {
  title: string;
  description?: string;
  parent_id?: string | null;
  assignee?: string | null;
}

export const SESSION_STATUSES = ["running", "paused", "exited"] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export interface Session {
  id: string;
  task_id: string;
  pid: number | null;
  status: SessionStatus;
  cwd: string;
  exit_code: number | null;
  started_at: string;
  ended_at: string | null;
}

export interface BoardTask extends Task {
  artifacts: { label: string | null; url: string }[];
  question: string | null;
  session: Session | null;
}

export class StoreError extends Error {}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo',
  parent_id TEXT REFERENCES tasks(id),
  depth INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  assignee TEXT,
  last_update TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_parent ON tasks(parent_id);
CREATE INDEX IF NOT EXISTS tasks_status ON tasks(status);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  actor TEXT NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_task ON events(task_id);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  pid INTEGER,
  status TEXT NOT NULL DEFAULT 'running',
  cwd TEXT NOT NULL,
  exit_code INTEGER,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS sessions_task ON sessions(task_id);
`;

const now = () => new Date().toISOString();
const newId = () => randomBytes(3).toString("hex");

export class Store {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
  }

  close() {
    this.db.close();
  }

  get(id: string): Task {
    const row = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Task | undefined;
    if (!row) throw new StoreError(`task ${id} not found`);
    return row;
  }

  list(filter: { status?: Status; assignee?: string; parent_id?: string | null } = {}): Task[] {
    const where: string[] = [];
    const args: (string | null)[] = [];
    if (filter.status) { where.push("status = ?"); args.push(filter.status); }
    if (filter.assignee) { where.push("assignee = ?"); args.push(filter.assignee); }
    if (filter.parent_id !== undefined) {
      if (filter.parent_id === null) where.push("parent_id IS NULL");
      else { where.push("parent_id = ?"); args.push(filter.parent_id); }
    }
    const sql = `SELECT * FROM tasks ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at`;
    return this.db.prepare(sql).all(...args) as unknown as Task[];
  }

  events(taskId: string): Event[] {
    this.get(taskId);
    return this.db.prepare("SELECT * FROM events WHERE task_id = ? ORDER BY id").all(taskId) as unknown as Event[];
  }

  create(actor: string, input: CreateInput): Task {
    const title = input.title.trim();
    if (!title) throw new StoreError("title is required");
    let depth = 0;
    if (input.parent_id) {
      const parent = this.get(input.parent_id);
      depth = parent.depth + 1;
      if (depth > MAX_DEPTH) throw new StoreError(`max task depth ${MAX_DEPTH} exceeded`);
    }
    const id = newId();
    const ts = now();
    this.db.prepare(
      `INSERT INTO tasks (id, title, description, status, parent_id, depth, created_by, assignee, created_at, updated_at)
       VALUES (?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?)`,
    ).run(id, title, input.description ?? "", input.parent_id ?? null, depth, actor, input.assignee ?? null, ts, ts);
    this.log(id, actor, "created", title);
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
    this.db.prepare("UPDATE tasks SET assignee = ?, status = 'in_progress', updated_at = ? WHERE id = ?").run(actor, now(), id);
    this.log(id, actor, "claimed", "");
    return this.get(id);
  }

  release(actor: string, id: string): Task {
    const task = this.get(id);
    if (task.assignee !== actor) throw new StoreError(`task ${id} is not assigned to ${actor}`);
    this.db.prepare("UPDATE tasks SET assignee = NULL, status = 'todo', updated_at = ? WHERE id = ?").run(now(), id);
    this.log(id, actor, "released", "");
    return this.get(id);
  }

  update(actor: string, id: string, message: string): Task {
    this.get(id);
    this.db.prepare("UPDATE tasks SET last_update = ?, updated_at = ? WHERE id = ?").run(message, now(), id);
    this.log(id, actor, "update", message);
    return this.get(id);
  }

  setStatus(actor: string, id: string, status: Status, message?: string): Task {
    this.get(id);
    this.db.prepare("UPDATE tasks SET status = ?, last_update = COALESCE(?, last_update), updated_at = ? WHERE id = ?")
      .run(status, message ?? null, now(), id);
    this.log(id, actor, "status", message ? `${status}: ${message}` : status);
    return this.get(id);
  }

  addArtifact(actor: string, id: string, url: string, label?: string): Task {
    this.get(id);
    this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now(), id);
    this.log(id, actor, "artifact", label ? `${label} ${url}` : url);
    return this.get(id);
  }

  needsHuman(actor: string, id: string, question: string): Task {
    this.get(id);
    this.db.prepare("UPDATE tasks SET status = 'blocked', last_update = ?, updated_at = ? WHERE id = ?").run(question, now(), id);
    this.log(id, actor, "needs_human", question);
    return this.get(id);
  }

  answer(actor: string, id: string, message: string): Task {
    const task = this.get(id);
    if (task.status !== "blocked") throw new StoreError(`task ${id} is not blocked`);
    const status: Status = task.assignee ? "in_progress" : "todo";
    this.db.prepare("UPDATE tasks SET status = ?, last_update = ?, updated_at = ? WHERE id = ?").run(status, message, now(), id);
    this.log(id, actor, "answer", message);
    return this.get(id);
  }

  board(): BoardTask[] {
    const tasks = this.list();
    const artifacts = this.db.prepare("SELECT task_id, body FROM events WHERE kind = 'artifact' ORDER BY id")
      .all() as unknown as { task_id: string; body: string }[];
    const byTask = new Map<string, BoardTask["artifacts"]>();
    for (const a of artifacts) {
      const i = a.body.lastIndexOf(" ");
      const entry = i === -1 ? { label: null, url: a.body } : { label: a.body.slice(0, i), url: a.body.slice(i + 1) };
      byTask.set(a.task_id, [...(byTask.get(a.task_id) ?? []), entry]);
    }
    const questions = new Map(this.openQuestions().map((q) => [q.task_id, q.body]));
    const sessions = new Map<string, Session>();
    for (const s of this.db.prepare("SELECT * FROM sessions ORDER BY started_at").all() as unknown as Session[]) {
      const prev = sessions.get(s.task_id);
      if (!prev || prev.status === "exited") sessions.set(s.task_id, s);
    }
    return tasks.map((t) => ({
      ...t, artifacts: byTask.get(t.id) ?? [], question: questions.get(t.id) ?? null, session: sessions.get(t.id) ?? null,
    }));
  }

  rootOf(id: string): string {
    let t = this.get(id);
    while (t.parent_id) t = this.get(t.parent_id);
    return t.id;
  }

  createSession(taskId: string, cwd: string): Session {
    this.get(taskId);
    const id = newId();
    this.db.prepare("INSERT INTO sessions (id, task_id, status, cwd, started_at) VALUES (?, ?, 'running', ?, ?)").run(id, taskId, cwd, now());
    return this.getSession(id);
  }

  getSession(id: string): Session {
    const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Session | undefined;
    if (!row) throw new StoreError(`session ${id} not found`);
    return row;
  }

  activeSessions(): Session[] {
    return this.db.prepare("SELECT * FROM sessions WHERE status != 'exited' ORDER BY started_at").all() as unknown as Session[];
  }

  setSessionPid(id: string, pid: number) {
    this.db.prepare("UPDATE sessions SET pid = ? WHERE id = ?").run(pid, id);
  }

  setSessionStatus(id: string, status: SessionStatus, exitCode?: number | null): Session {
    this.getSession(id);
    const ended = status === "exited" ? now() : null;
    this.db.prepare("UPDATE sessions SET status = ?, exit_code = COALESCE(?, exit_code), ended_at = COALESCE(?, ended_at) WHERE id = ?")
      .run(status, exitCode ?? null, ended, id);
    return this.getSession(id);
  }

  dataVersion(): number {
    return Number((this.db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version);
  }

  openQuestions(): Event[] {
    return this.db.prepare(
      `SELECT e.* FROM events e JOIN tasks t ON t.id = e.task_id
       WHERE e.kind = 'needs_human' AND t.status = 'blocked'
         AND e.id = (SELECT MAX(id) FROM events WHERE task_id = t.id AND kind = 'needs_human')
       ORDER BY e.id`,
    ).all() as unknown as Event[];
  }

  tree(rootId?: string): (Task & { children: Task[] })[] {
    const all = this.list();
    const byParent = new Map<string | null, Task[]>();
    for (const t of all) {
      const list = byParent.get(t.parent_id) ?? [];
      list.push(t);
      byParent.set(t.parent_id, list);
    }
    const build = (parent: string | null): (Task & { children: Task[] })[] =>
      (byParent.get(parent) ?? []).map((t) => ({ ...t, children: build(t.id) }));
    return rootId ? [{ ...this.get(rootId), children: build(rootId) }] : build(null);
  }

  private log(taskId: string, actor: string, kind: EventKind, body: string) {
    this.db.prepare("INSERT INTO events (task_id, actor, kind, body, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(taskId, actor, kind, body, now());
  }
}
