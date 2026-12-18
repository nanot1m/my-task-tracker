import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const STATUSES = ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"] as const;
export type Status = (typeof STATUSES)[number];

export const EVENT_KINDS = ["manual_done", "created", "claimed", "released", "status", "update", "artifact", "needs_human", "poll", "answer", "message", "merge", "conflict"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const MAX_DEPTH = 4;

export interface Project {
  id: string;
  name: string;
  path: string;
  auto_merge: boolean;
  auto_resolve: boolean;
  reserve_chat_slot: boolean;
  auto_update_main: boolean;
  update_command: string | null;
  codex_model: string | null;
  created_at: string;
}

export type CanvasDocument = Record<string, unknown>;

export interface Canvas {
  project_id: string;
  document: CanvasDocument;
  updated_at: string | null;
}

export interface Planner { agent: Agent; model: string; access?: "default" | "read" | "plan" | "manage" }
export interface ChatSession { session_id: string; started: boolean; planner?: Planner & { thread: string } }

export interface Task {
  id: string;
  title: string;
  description: string;
  status: Status;
  project_id: string | null;
  parent_id: string | null;
  depth: number;
  created_by: string;
  assignee: string | null;
  last_update: string | null;
  position: number;
  // null inherits the project toggle; see Store.autoMerge.
  auto_merge: boolean | null;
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

export interface GitEvent {
  id: number;
  project_id: string;
  actor: string;
  action: string;
  body: string;
  ok: boolean;
  created_at: string;
}

export type InitialStatus = "backlog" | "todo";

export interface CreateInput {
  depends_on?: string[];
  status?: InitialStatus;
  title: string;
  description?: string;
  project?: string | null;
  parent_id?: string | null;
  assignee?: string | null;
  auto_merge?: boolean;
}

export const AGENTS = ["claude", "codex"] as const;
export type Agent = (typeof AGENTS)[number];

export const SESSION_STATUSES = ["running", "paused", "exited"] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];
// null on an exited session means the reason was never recorded, not that it failed.
export const EXIT_REASONS = ["completed", "failed", "startup_failed", "stopped", "killed", "lost"] as const;
export type ExitReason = (typeof EXIT_REASONS)[number];

export interface Session {
  id: string;
  task_id: string;
  parent_id: string | null;
  agent: Agent;
  model: string | null;
  conversation_id: string | null;
  actor: string;
  pid: number | null;
  status: SessionStatus;
  cwd: string;
  exit_code: number | null;
  exit_reason: ExitReason | null;
  started_at: string;
  ended_at: string | null;
  resolving: 0 | 1;
}

export interface AgentGraph {
  nodes: Session[];
  edges: { from: string; to: string }[];
}

export interface Poll {
  id: string;
  task_id: string;
  actor: string;
  question: string;
  options: string[];
  multi: boolean;
  status: "open" | "closed";
  votes: { voter: string; option: number }[];
  result: string | null;
  created_at: string;
  closed_at: string | null;
}

export type MergeOutcome = "merged" | "skipped" | "failed";
export interface MergeDecision { outcome: MergeOutcome; auto: boolean; reason: string | null; url: string }

export type PrState = "open" | "draft" | "merged" | "closed";
export type ChecksState = "none" | "pending" | "passing" | "failing";
export type ReviewState = "none" | "approved" | "changes_requested" | "review_required";
export type Mergeability = "unknown" | "clean" | "conflicts" | "blocked";
export interface PrStatus {
  state: PrState;
  checks: { state: ChecksState; total: number; pending: number; failed: number };
  review: ReviewState;
  mergeability: Mergeability;
  base_oid?: string | null;
  created_at?: string | null;
  error: string | null;
}
export interface CachedPrStatus extends PrStatus { fetched_at: string }

export interface BoardTask extends Task {
  depends_on: string[];
  blocked_by: string[];
  auto_merge_effective: boolean;
  artifacts: { label: string | null; url: string; pr: CachedPrStatus | null; conflicts?: boolean }[];
  merge: MergeDecision | null;
  question: string | null;
  poll: Poll | null;
  session: Session | null;
  conflict_resolution: "resolving" | "manual" | null;
}

export const MAX_AUTO_RESOLVE_ATTEMPTS = 2;

export interface Limits { max_sessions: number; max_per_goal: number; max_resolvers: number }
export const LIMIT_KEYS: (keyof Limits)[] = ["max_sessions", "max_per_goal", "max_resolvers"];
export const LIMIT_RANGE = { min: 1, max: 20 };

export class StoreError extends Error {}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  path TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'backlog',
  project_id TEXT REFERENCES projects(id),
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
CREATE TABLE IF NOT EXISTS task_dependencies (
  task_id TEXT REFERENCES tasks(id), prerequisite TEXT REFERENCES tasks(id),
  PRIMARY KEY(task_id, prerequisite)
);
CREATE TABLE IF NOT EXISTS scheduling (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id), automatic INTEGER NOT NULL,
  options TEXT NOT NULL, attempted INTEGER NOT NULL DEFAULT 0
);
CREATE TRIGGER IF NOT EXISTS reset_scheduling AFTER UPDATE OF status ON tasks
WHEN NEW.status != OLD.status BEGIN
  DELETE FROM scheduling WHERE task_id = NEW.id;
END;
CREATE INDEX IF NOT EXISTS events_task ON events(task_id);
CREATE TABLE IF NOT EXISTS git_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id),
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  ok INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS git_events_project ON git_events(project_id);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  parent_id TEXT REFERENCES sessions(id),
  agent TEXT NOT NULL DEFAULT 'claude',
  conversation_id TEXT,
  actor TEXT NOT NULL DEFAULT '',
  pid INTEGER,
  status TEXT NOT NULL DEFAULT 'running',
  cwd TEXT NOT NULL,
  exit_code INTEGER,
  exit_reason TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  resolving INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sessions_task ON sessions(task_id);
CREATE TABLE IF NOT EXISTS polls (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  actor TEXT NOT NULL,
  question TEXT NOT NULL,
  options TEXT NOT NULL,
  multi INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  result TEXT,
  created_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE INDEX IF NOT EXISTS polls_task ON polls(task_id);
CREATE TABLE IF NOT EXISTS poll_votes (
  poll_id TEXT NOT NULL REFERENCES polls(id),
  voter TEXT NOT NULL,
  option INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (poll_id, voter, option)
);
CREATE TABLE IF NOT EXISTS canvases (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  document TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pr_status (
  url TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_sessions (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  session_id TEXT NOT NULL,
  started INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id),
  session_id TEXT NOT NULL,
  event TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_messages_session ON chat_messages(project_id, session_id);
CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

const now = () => new Date().toISOString();
type ProjectRow = Omit<Project, "auto_merge" | "auto_resolve" | "reserve_chat_slot" | "auto_update_main"> & { auto_merge: number; auto_resolve: number; reserve_chat_slot: number; auto_update_main: number };
const hydrateProject = (r: ProjectRow): Project => ({ ...r, auto_merge: r.auto_merge === 1, auto_resolve: r.auto_resolve === 1, reserve_chat_slot: r.reserve_chat_slot === 1, auto_update_main: r.auto_update_main === 1 });
type TaskRow = Omit<Task, "auto_merge"> & { auto_merge: number | null };
const hydrateTask = (r: TaskRow): Task => ({ ...r, auto_merge: r.auto_merge === null ? null : r.auto_merge === 1 });
export const normalizeUrl = (url: string) => url.trim().replace(/\/+$/, "").replace(/^https?:\/\/[^/]+/i, (h) => h.toLowerCase());
type Artifact = { label: string | null; url: string };
const parseArtifact = (body: string): Artifact => {
  const i = body.lastIndexOf(" ");
  return i === -1 ? { label: null, url: body } : { label: body.slice(0, i), url: body.slice(i + 1) };
};
const dedupeArtifacts = (entries: Artifact[]): Artifact[] => {
  const seen = new Map<string, Artifact>();
  for (const e of entries) {
    const key = normalizeUrl(e.url);
    const prev = seen.get(key);
    seen.set(key, prev ? { url: prev.url, label: e.label ?? prev.label } : e);
  }
  return [...seen.values()];
};
export const mergeBody = (d: MergeDecision): string => {
  const head = d.auto ? "auto-merge" : "merge";
  if (d.outcome === "merged") return `${d.auto ? "auto-merged" : "merged"} ${d.url}`;
  return `${head} ${d.outcome}: ${d.reason ?? ""} (${d.url})`;
};

export const WAITING_REASON = /^(checks still running|GitHub has not computed)/;
export const isWaiting = (d: MergeDecision): boolean => d.outcome === "skipped" && WAITING_REASON.test(d.reason ?? "");

export const parseMerge = (body: string): MergeDecision | null => {
  const merged = /^(auto-)?merged (\S+)$/.exec(body);
  if (merged) return { outcome: "merged", auto: !!merged[1], reason: null, url: merged[2]! };
  const m = /^(auto-)?merge (skipped|failed): (.*) \((\S+)\)$/s.exec(body);
  if (!m) return null;
  return { outcome: m[2] as MergeOutcome, auto: !!m[1], reason: m[3]!, url: m[4]! };
};

export const isPullRequest = (url: string) => /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/.test(url);
const newId = () => randomBytes(3).toString("hex");

export class Store {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
    const columns = (table: string) => (this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
    if (!columns("projects").includes("auto_merge")) this.db.exec("ALTER TABLE projects ADD COLUMN auto_merge INTEGER NOT NULL DEFAULT 0");
    if (!columns("projects").includes("auto_resolve")) this.db.exec("ALTER TABLE projects ADD COLUMN auto_resolve INTEGER NOT NULL DEFAULT 1");
    if (!columns("projects").includes("reserve_chat_slot")) this.db.exec("ALTER TABLE projects ADD COLUMN reserve_chat_slot INTEGER NOT NULL DEFAULT 0");
    if (!columns("chat_sessions").includes("planner")) this.db.exec("ALTER TABLE chat_sessions ADD COLUMN planner TEXT");
    if (!columns("projects").includes("codex_model")) this.db.exec("ALTER TABLE projects ADD COLUMN codex_model TEXT");
    if (!columns("projects").includes("auto_update_main")) this.db.exec("ALTER TABLE projects ADD COLUMN auto_update_main INTEGER NOT NULL DEFAULT 1");
    if (!columns("projects").includes("update_command")) this.db.exec("ALTER TABLE projects ADD COLUMN update_command TEXT");
    if (!columns("tasks").includes("project_id")) this.db.exec("ALTER TABLE tasks ADD COLUMN project_id TEXT REFERENCES projects(id)");
    if (!columns("tasks").includes("auto_merge")) this.db.exec("ALTER TABLE tasks ADD COLUMN auto_merge INTEGER");
    if (!columns("sessions").includes("parent_id")) this.db.exec("ALTER TABLE sessions ADD COLUMN parent_id TEXT REFERENCES sessions(id)");
    if (!columns("sessions").includes("agent")) this.db.exec("ALTER TABLE sessions ADD COLUMN agent TEXT NOT NULL DEFAULT 'claude'");
    if (!columns("sessions").includes("model")) this.db.exec("ALTER TABLE sessions ADD COLUMN model TEXT");
    if (!columns("sessions").includes("conversation_id")) this.db.exec("ALTER TABLE sessions ADD COLUMN conversation_id TEXT");
    if (!columns("sessions").includes("actor")) this.db.exec("ALTER TABLE sessions ADD COLUMN actor TEXT NOT NULL DEFAULT ''");
    if (!columns("sessions").includes("exit_reason")) this.db.exec("ALTER TABLE sessions ADD COLUMN exit_reason TEXT");
    if (!columns("sessions").includes("resolving")) this.db.exec("ALTER TABLE sessions ADD COLUMN resolving INTEGER NOT NULL DEFAULT 0");
    this.db.exec("UPDATE sessions SET actor = 'agent:' || id WHERE actor = ''");
    if (!columns("tasks").includes("position")) {
      this.db.exec("ALTER TABLE tasks ADD COLUMN position REAL NOT NULL DEFAULT 0");
      this.db.exec(`UPDATE tasks SET position = (SELECT COUNT(*) FROM tasks o WHERE o.status = tasks.status
        AND (o.created_at < tasks.created_at OR (o.created_at = tasks.created_at AND o.rowid <= tasks.rowid)))`);
    }
    this.db.exec(`CREATE TRIGGER IF NOT EXISTS move_to_column_bottom AFTER UPDATE OF status ON tasks
      WHEN NEW.status != OLD.status BEGIN
        UPDATE tasks SET position = (SELECT COALESCE(MAX(position), 0) + 1 FROM tasks WHERE status = NEW.status AND id != NEW.id) WHERE id = NEW.id;
      END`);
    this.migrateOnce("backlog", () => {
      // Todo becomes the automatic-pickup column, so pre-existing unassigned Todo work must not launch on upgrade.
      const ts = now();
      const ids = (this.db.prepare("SELECT id FROM tasks WHERE status = 'todo' AND assignee IS NULL").all() as { id: string }[]).map((r) => r.id);
      for (const id of ids) {
        this.db.prepare("UPDATE tasks SET status = 'backlog', updated_at = ? WHERE id = ?").run(ts, id);
        this.log(id, "system", "status", "backlog: moved from Todo during upgrade; move it back to Todo when it is ready for pickup");
      }
    });
  }

  private migrateOnce(name: string, apply: () => void) {
    this.transaction(() => {
      if (this.db.prepare("SELECT 1 FROM migrations WHERE name = ?").get(name)) return;
      apply();
      this.db.prepare("INSERT INTO migrations (name, applied_at) VALUES (?, ?)").run(name, now());
    });
  }

  addProject(name: string, path: string): Project {
    const n = name.trim();
    if (!n) throw new StoreError("project name is required");
    if (!path.startsWith("/")) throw new StoreError("project path must be absolute");
    if (this.findProject(n)) throw new StoreError(`project ${n} already exists`);
    const id = newId();
    this.db.prepare("INSERT INTO projects (id, name, path, created_at) VALUES (?, ?, ?, ?)").run(id, n, path.replace(/\/+$/, ""), now());
    return this.getProject(id);
  }

  projects(): Project[] {
    return (this.db.prepare("SELECT * FROM projects ORDER BY name").all() as unknown as ProjectRow[]).map(hydrateProject);
  }

  getProject(id: string): Project {
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow | undefined;
    if (!row) throw new StoreError(`project ${id} not found`);
    return hydrateProject(row);
  }

  findProject(ref: string): Project | null {
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ? OR name = ?").get(ref, ref) as ProjectRow | undefined;
    return row ? hydrateProject(row) : null;
  }

  setAutoMerge(id: string, on: boolean): Project {
    this.getProject(id);
    this.db.prepare("UPDATE projects SET auto_merge = ? WHERE id = ?").run(on ? 1 : 0, id);
    return this.getProject(id);
  }

  setAutoResolve(id: string, on: boolean): Project {
    this.getProject(id);
    this.db.prepare("UPDATE projects SET auto_resolve = ? WHERE id = ?").run(on ? 1 : 0, id);
    return this.getProject(id);
  }

  setReserveChatSlot(id: string, on: boolean): Project {
    this.getProject(id);
    this.db.prepare("UPDATE projects SET reserve_chat_slot = ? WHERE id = ?").run(on ? 1 : 0, id);
    return this.getProject(id);
  }

  setAutoUpdateMain(id: string, on: boolean): Project {
    this.getProject(id);
    this.db.prepare("UPDATE projects SET auto_update_main = ? WHERE id = ?").run(on ? 1 : 0, id);
    return this.getProject(id);
  }

  setUpdateCommand(id: string, command: string | null): Project {
    this.getProject(id);
    this.db.prepare("UPDATE projects SET update_command = ? WHERE id = ?").run(command?.trim() || null, id);
    return this.getProject(id);
  }

  setCodexModel(id: string, model: string | null): Project {
    this.getProject(id);
    this.db.prepare("UPDATE projects SET codex_model = ? WHERE id = ?").run(model?.trim() || null, id);
    return this.getProject(id);
  }

  // Persisted caps win over the server's defaults so a change applies without a restart.
  limits(defaults: Limits): Limits {
    const rows = this.db.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[];
    const stored = Object.fromEntries(rows.map((r) => [r.key, Number(r.value)]));
    return { max_sessions: stored.max_sessions ?? defaults.max_sessions, max_per_goal: stored.max_per_goal ?? defaults.max_per_goal, max_resolvers: stored.max_resolvers ?? defaults.max_resolvers };
  }

  setLimits(patch: Partial<Record<keyof Limits, unknown>>, defaults: Limits): Limits {
    for (const key of LIMIT_KEYS) {
      if (patch[key] === undefined) continue;
      const n = Number(patch[key]);
      if (!Number.isInteger(n) || n < LIMIT_RANGE.min || n > LIMIT_RANGE.max) throw new StoreError(`${key} must be an integer between ${LIMIT_RANGE.min} and ${LIMIT_RANGE.max}`);
      this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(n));
    }
    return this.limits(defaults);
  }

  resolveProject(ref: string): Project {
    const p = this.findProject(ref);
    if (!p) throw new StoreError(`project ${ref} not found; known: ${this.projects().map((x) => x.name).join(", ") || "none"}`);
    return p;
  }

  getCanvas(projectId: string): Canvas {
    this.getProject(projectId);
    const row = this.db.prepare("SELECT document, updated_at FROM canvases WHERE project_id = ?").get(projectId) as
      | { document: string; updated_at: string } | undefined;
    if (!row) return { project_id: projectId, document: {}, updated_at: null };
    return { project_id: projectId, document: JSON.parse(row.document) as CanvasDocument, updated_at: row.updated_at };
  }

  putCanvas(projectId: string, document: CanvasDocument): Canvas {
    this.getProject(projectId);
    if (document === null || typeof document !== "object" || Array.isArray(document)) throw new StoreError("canvas document must be a JSON object");
    this.db.prepare(
      `INSERT INTO canvases (project_id, document, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET document = excluded.document, updated_at = excluded.updated_at`,
    ).run(projectId, JSON.stringify(document), now());
    return this.getCanvas(projectId);
  }

  chatSession(projectId: string): ChatSession | null {
    const row = this.db.prepare("SELECT session_id, started, planner FROM chat_sessions WHERE project_id = ?").get(projectId) as { session_id: string; planner: string | null; started: number } | undefined;
    return row ? { session_id: row.session_id, started: row.started === 1, ...(row.planner && { planner: JSON.parse(row.planner) }) } : null;
  }

  setChatSession(projectId: string, session: ChatSession) {
    this.getProject(projectId);
    this.db.prepare(
      `INSERT INTO chat_sessions (project_id, session_id, started, planner) VALUES (?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET session_id = excluded.session_id, started = excluded.started, planner = excluded.planner`,
    ).run(projectId, session.session_id, session.started ? 1 : 0, session.planner ? JSON.stringify(session.planner) : null);
  }

  appendChatEvent(projectId: string, sessionId: string, event: unknown) {
    this.db.prepare("INSERT INTO chat_messages (project_id, session_id, event, created_at) VALUES (?, ?, ?, ?)").run(projectId, sessionId, JSON.stringify(event), now());
  }

  chatHistory(projectId: string, sessionId: string): unknown[] {
    return (this.db.prepare("SELECT event FROM chat_messages WHERE project_id = ? AND session_id = ? ORDER BY id").all(projectId, sessionId) as { event: string }[]).map((r) => JSON.parse(r.event));
  }

  close() {
    this.db.close();
  }

  get(id: string): Task {
    const row = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as unknown as TaskRow | undefined;
    if (!row) throw new StoreError(`task ${id} not found`);
    return hydrateTask(row);
  }

  // Task setting first, then the project toggle; tasks without a project never auto-merge.
  autoMerge(task: Task): boolean {
    if (task.auto_merge !== null) return task.auto_merge;
    return task.project_id ? this.getProject(task.project_id).auto_merge : false;
  }

  setTaskAutoMerge(actor: string, id: string, on: boolean): Task {
    this.get(id);
    this.db.prepare("UPDATE tasks SET auto_merge = ?, updated_at = ? WHERE id = ?").run(on ? 1 : 0, now(), id);
    this.log(id, actor, "update", `auto-merge ${on ? "on" : "off"}`);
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
    const task = this.get(id);
    if (!Array.isArray(dependsOn) || dependsOn.some((d) => typeof d !== "string")) throw new StoreError("depends_on must be an array of task IDs");
    const wanted = [...new Set(dependsOn)];
    for (const dependency of wanted) {
      if (dependency === id) throw new StoreError("a task cannot depend on itself");
      this.get(dependency);
      for (let ancestor = task.parent_id; ancestor; ancestor = this.get(ancestor).parent_id)
        if (ancestor === dependency) throw new StoreError("cannot depend on an ancestor");
      if (this.dependsOn(dependency, id)) throw new StoreError(`#${dependency} already runs after #${id}`);
    }
    this.transaction(() => {
      const before = this.dependencies(id);
      this.db.prepare("DELETE FROM task_dependencies WHERE task_id = ?").run(id);
      for (const dependency of wanted) this.db.prepare("INSERT INTO task_dependencies VALUES (?, ?)").run(id, dependency);
      const after = this.dependencies(id);
      if (before.join() !== after.join()) this.log(id, actor, "update", after.length ? `runs after ${after.map((d) => "#" + d).join(", ")}` : "runs in any order");
    });
    return this.get(id);
  }

  private dependsOn(id: string, target: string, seen = new Set<string>()): boolean {
    if (seen.has(id)) return false;
    seen.add(id);
    return this.dependencies(id).some((d) => d === target || this.dependsOn(d, target, seen));
  }

  unfinishedChildren(id: string): Task[] {
    return this.list({ parent_id: id }).filter((c) => c.status !== "done" && c.status !== "cancelled");
  }

  // A parent is only worked on, by a person or a verification agent, after every subtask has finished.
  private assertChildrenFinished(id: string) {
    const pending = this.unfinishedChildren(id);
    if (pending.length) throw new StoreError(`task ${id} has unfinished subtasks: ${pending.map((c) => `#${c.id} "${c.title}"`).join(", ")}`);
  }

  // Run on a goal with unfinished children queues it without moving it, so its entry is found here rather than in In progress.
  queued(): Task[] {
    return this.db.prepare(`SELECT t.* FROM tasks t JOIN scheduling s ON s.task_id = t.id
      WHERE s.automatic = 0 AND t.status NOT IN ('done', 'cancelled') ORDER BY t.position, t.created_at`).all() as unknown as Task[];
  }

  scheduling(id: string) {
    const row = this.db.prepare("SELECT * FROM scheduling WHERE task_id = ?").get(id);
    return row && {
      automatic: !!row.automatic, attempted: !!row.attempted,
      options: JSON.parse(String(row.options)) as { agent?: Agent; model?: string; parent?: string | null },
    };
  }

  private transaction<T>(write: () => T): T {
    if (this.db.isTransaction) return write();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = write();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  enqueue(actor: string, id: string, automatic: boolean, options: { agent?: Agent; model?: string; parent?: string | null }) {
    return this.transaction(() => {
      const t = this.get(id);
      if (automatic && (t.status !== "todo" || t.assignee || this.sessionsForTask(id).length)) return false;
      if (t.status !== "in_progress" && !this.unfinishedChildren(id).length) this.setStatus(actor, id, "in_progress");
      this.db.prepare("INSERT OR IGNORE INTO scheduling(task_id, automatic, options) VALUES (?, ?, ?)")
        .run(id, Number(automatic), JSON.stringify(options));
      return true;
    });
  }

  // A queued leaf sits in In progress only because of its pending launch, so cancelling returns it to Backlog.
  dequeue(actor: string, id: string): Task {
    return this.transaction(() => {
      const t = this.get(id);
      if (t.status === "in_progress" && !t.assignee && !this.unfinishedChildren(id).length) return this.setStatus(actor, id, "backlog", "launch cancelled");
      this.db.prepare("DELETE FROM scheduling WHERE task_id = ?").run(id);
      this.update(actor, id, "launch cancelled");
      return this.get(id);
    });
  }

  // A task that already ran is picked up again only after a human puts it back in Todo.
  humanReady(id: string): boolean {
    if (!this.sessionsForTask(id).length) return true;
    const event = this.db.prepare(`SELECT actor FROM events WHERE task_id = ? AND
      (kind IN ('released', 'answer') OR (kind = 'status' AND body LIKE 'todo%')) ORDER BY id DESC LIMIT 1`).get(id);
    return String(event?.actor ?? "").startsWith("human:");
  }

  pickup(id: string): boolean {
    return this.transaction(() => {
      const t = this.get(id);
      if (t.status !== "todo" || t.assignee || !this.ready(id) || !this.humanReady(id) || this.unfinishedChildren(id).length) return false;
      const options = this.scheduling(id)?.options ?? {};
      this.setStatus("system", id, "in_progress");
      return this.reserveLaunch(id, options);
    });
  }

  reserveLaunch(id: string, options: object = {}): boolean {
    return this.db.prepare(`INSERT INTO scheduling(task_id, automatic, options, attempted)
      SELECT id, 0, ?, 1 FROM tasks WHERE id = ? AND status = 'in_progress' AND assignee IS NULL
      ON CONFLICT(task_id) DO UPDATE SET attempted = 1 WHERE attempted = 0`).run(JSON.stringify(options), id).changes === 1;
  }

  create(actor: string, input: CreateInput): Task {
    const title = input.title.trim();
    if (!title) throw new StoreError("title is required");
    let depth = 0;
    let projectId: string | null = input.project ? this.resolveProject(input.project).id : null;
    if (input.parent_id) {
      const parent = this.get(input.parent_id);
      depth = parent.depth + 1;
      if (depth > MAX_DEPTH) throw new StoreError(`max task depth ${MAX_DEPTH} exceeded`);
      projectId ??= parent.project_id;
    } else if (!projectId) {
      const all = this.projects();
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
    const autoMerge = input.auto_merge ?? (projectId ? this.getProject(projectId).auto_merge : null);
    this.transaction(() => {
      this.db.prepare(
        `INSERT INTO tasks (id, title, description, status, project_id, parent_id, depth, created_by, assignee, position, auto_merge, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM tasks WHERE status = ?), ?, ?, ?)`,
      ).run(id, title, input.description ?? "", status, projectId, input.parent_id ?? null, depth, actor, input.assignee ?? null, status, autoMerge === null ? null : autoMerge ? 1 : 0, ts, ts);
      for (const dependency of dependencies)
        this.db.prepare("INSERT INTO task_dependencies VALUES (?, ?)").run(id, dependency);
      this.log(id, actor, "created", title);
      if (dependencies.size) this.log(id, actor, "update", `runs after ${[...dependencies].map((d) => "#" + d).join(", ")}`);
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
    this.log(id, actor, "claimed", "");
    return this.get(id);
  }

  release(actor: string, id: string): Task {
    const task = this.get(id);
    if (task.assignee !== actor) throw new StoreError(`task ${id} is not assigned to ${actor}`);
    this.db.prepare("UPDATE tasks SET assignee = NULL, status = 'backlog', updated_at = ? WHERE id = ?").run(now(), id);
    this.log(id, actor, "released", "");
    return this.get(id);
  }

  unassign(actor: string, id: string): Task {
    const task = this.get(id);
    if (!task.assignee) return task;
    const status: Status = task.status === "in_progress" ? "backlog" : task.status;
    this.db.prepare("UPDATE tasks SET assignee = NULL, status = ?, updated_at = ? WHERE id = ?").run(status, now(), id);
    this.log(id, actor, "released", `unassigned ${task.assignee}`);
    return this.get(id);
  }

  sessionsForTask(taskId: string): Session[] {
    this.get(taskId);
    return this.db.prepare("SELECT * FROM sessions WHERE task_id = ? ORDER BY started_at").all(taskId) as unknown as Session[];
  }

  update(actor: string, id: string, message: string): Task {
    this.get(id);
    this.db.prepare("UPDATE tasks SET last_update = ?, updated_at = ? WHERE id = ?").run(message, now(), id);
    this.log(id, actor, "update", message);
    return this.get(id);
  }

  recordMerge(actor: string, id: string, decision: MergeDecision): Task {
    this.get(id);
    const body = mergeBody(decision);
    this.db.prepare("UPDATE tasks SET last_update = ?, updated_at = ? WHERE id = ?").run(body, now(), id);
    this.log(id, actor, "merge", body);
    return this.get(id);
  }

  recordConflict(actor: string, id: string, body: string): Task {
    this.get(id);
    this.db.prepare("UPDATE tasks SET last_update = ?, updated_at = ? WHERE id = ?").run(body, now(), id);
    this.log(id, actor, "conflict", body);
    return this.get(id);
  }

  lastConflictEvent(id: string): Event | null {
    return (this.db.prepare("SELECT * FROM events WHERE task_id = ? AND kind = 'conflict' ORDER BY id DESC LIMIT 1").get(id) as Event | undefined) ?? null;
  }

  // Attempts since the base branch last moved; `triggered` = GitHub re-reported conflicts since, `retry` = a human asked to bypass the guard once.
  autoResolveAttempts(id: string, url: string, base: string | null = null): { count: number; lastBase: string | null; triggered: boolean; retry: boolean } {
    const rows = this.db.prepare("SELECT body FROM events WHERE task_id = ? AND kind = 'conflict' ORDER BY id").all(id) as unknown as { body: string }[];
    const key = normalizeUrl(url);
    let count = 0;
    let lastBase: string | null = null;
    let triggered = false;
    let retry = false;
    for (const r of rows) {
      const m = /^(auto-resolve started|conflicts returned) \(base (\S+)\) (\S+)$/.exec(r.body);
      if (m && normalizeUrl(m[3]!) === key) {
        if (m[1] === "conflicts returned") { triggered = true; continue; }
        const at = m[2] === "unknown" ? null : m[2]!;
        if (at !== lastBase) count = 0;
        count++;
        lastBase = at;
        triggered = false;
        retry = false;
        continue;
      }
      const rr = /^auto-resolve retry requested (\S+)$/.exec(r.body);
      if (rr && normalizeUrl(rr[1]!) === key) retry = true;
    }
    if (base !== null && lastBase !== base) count = 0;
    return { count, lastBase, triggered, retry };
  }

  requestResolveRetry(actor: string, id: string): Task {
    const url = this.pullRequest(id);
    if (!url) throw new StoreError(`task ${id} has no pull request artifact`);
    return this.recordConflict(actor, id, `auto-resolve retry requested ${url}`);
  }

  autoMergeCandidates(): { task: Task; url: string }[] {
    const out: { task: Task; url: string }[] = [];
    for (const task of this.list()) {
      if (!["in_review", "done"].includes(task.status) || !this.autoMerge(task) || this.manuallyDone(task.id)) continue;
      const url = this.pullRequest(task.id);
      if (!url || !this.awaitingMerge(task.id)) continue;
      out.push({ task, url });
    }
    return out;
  }

  lastMerge(id: string): MergeDecision | null {
    const last = this.db.prepare("SELECT body FROM events WHERE task_id = ? AND kind = 'merge' ORDER BY id DESC LIMIT 1").get(id);
    return last ? parseMerge(String(last.body)) : null;
  }

  // Reopening clears the override. A late agent "done" must not re-enable auto-merge.
  manuallyDone(id: string): boolean {
    const event = this.db.prepare(`SELECT kind FROM events WHERE task_id = ? AND
      (kind = 'manual_done' OR (kind = 'status' AND body != 'done' AND body NOT LIKE 'done:%'))
      ORDER BY id DESC LIMIT 1`).get(id);
    return this.get(id).status === "done" && event?.kind === "manual_done";
  }

  setStatus(actor: string, id: string, status: Status, message?: string, source?: "merge", cascade = true): Task & { moved?: string[] } {
    return this.transaction(() => {
      const task = this.get(id);
      if (status === "in_progress" && task.status !== "in_progress") this.assertChildrenFinished(id);
      if (actor.startsWith("agent:") && status === "in_review" && this.scheduling(id)?.attempted) {
        const pending = this.list({ parent_id: id }).find(child => child.status !== "done" || this.awaitingMerge(child.id));
        if (pending) throw new StoreError(`Child ${pending.id} still needs completion or PR merge before review`);
      }
      const manual = status === "done" && actor.startsWith("human:") && !source && !!this.pullRequest(id);
      if (manual) message ??= "Completed manually without changing the PR";
      this.db.prepare("UPDATE tasks SET status = ?, last_update = COALESCE(?, last_update), updated_at = ? WHERE id = ?")
        .run(status, message ?? null, now(), id);
      this.log(id, actor, manual ? "manual_done" : "status", message ? `${status}: ${message}` : status);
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
    if (this.unfinishedChildren(id).length || (parent.status !== "backlog" && parent.status !== "todo")) return;
    if (parent.status === "todo") { this.update("system", id, "ready for verification"); return; }
    const entry = this.scheduling(id);
    this.setStatus("system", id, "todo", "ready for verification");
    if (entry && !entry.automatic) this.db.prepare("INSERT INTO scheduling(task_id, automatic, options) VALUES (?, 0, ?)").run(id, JSON.stringify(entry.options));
  }

  // Reorders skip the event log and updated_at so dragging cards around does not read as task activity.
  move(actor: string, id: string, target: { status?: Status; before?: string | null }, cascade = true): Task & { moved?: string[] } {
    return this.transaction(() => {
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

  addArtifact(actor: string, id: string, url: string, label?: string): Task {
    const task = this.get(id);
    const existing = this.artifacts(id).find((a) => normalizeUrl(a.url) === normalizeUrl(url));
    if (existing && (!label || existing.label === label)) return task;
    this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now(), id);
    this.log(id, actor, "artifact", label ? `${label} ${url}` : url);
    if (!existing && isPullRequest(url) && (task.status === "backlog" || task.status === "todo" || task.status === "in_progress")) {
      this.db.prepare("UPDATE tasks SET status = 'in_review', last_update = ?, updated_at = ? WHERE id = ?").run(`PR opened: ${url}`, now(), id);
      this.log(id, actor, "status", "in_review: pull request opened");
    }
    return this.get(id);
  }

  // Returns the id of the message event so a queued message can be withdrawn with it.
  message(actor: string, id: string, text: string): number {
    this.get(id);
    const body = text.trim();
    if (!body) throw new StoreError("message is required");
    this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now(), id);
    return this.log(id, actor, "message", body);
  }

  deleteMessage(taskId: string, eventId: number): void {
    this.db.prepare("DELETE FROM events WHERE id = ? AND task_id = ? AND kind = 'message'").run(eventId, taskId);
  }

  // When the PR was first attached; the fallback for PR age before GitHub reports created_at.
  artifactAddedAt(id: string, url: string): string {
    const rows = this.db.prepare("SELECT body, created_at FROM events WHERE task_id = ? AND kind = 'artifact' ORDER BY id").all(id) as unknown as { body: string; created_at: string }[];
    return rows.find((r) => normalizeUrl(parseArtifact(r.body).url) === normalizeUrl(url))?.created_at ?? now();
  }

  artifacts(id: string): Artifact[] {
    const rows = this.db.prepare("SELECT body FROM events WHERE task_id = ? AND kind = 'artifact' ORDER BY id").all(id) as unknown as { body: string }[];
    return dedupeArtifacts(rows.map((r) => parseArtifact(r.body)));
  }

  putPrStatus(url: string, status: PrStatus): CachedPrStatus {
    const fetched_at = now();
    const prev = this.prStatuses().get(normalizeUrl(url));
    if (prev?.mergeability === "clean" && status.mergeability === "conflicts") {
      for (const p of this.pullRequests().filter((p) => normalizeUrl(p.url) === normalizeUrl(url) && p.task.status === "in_review"))
        this.recordConflict("system", p.task.id, `conflicts returned (base ${status.base_oid ?? "unknown"}) ${p.url}`);
    }
    this.db.prepare("INSERT INTO pr_status (url, status, fetched_at) VALUES (?, ?, ?) ON CONFLICT(url) DO UPDATE SET status = excluded.status, fetched_at = excluded.fetched_at")
      .run(normalizeUrl(url), JSON.stringify(status), fetched_at);
    return { ...status, fetched_at };
  }

  prStatuses(): Map<string, CachedPrStatus> {
    const rows = this.db.prepare("SELECT url, status, fetched_at FROM pr_status").all() as unknown as { url: string; status: string; fetched_at: string }[];
    return new Map(rows.map((r) => [r.url, { ...(JSON.parse(r.status) as PrStatus), fetched_at: r.fetched_at }]));
  }

  // Every PR artifact URL with the task it belongs to, deduplicated across tasks.
  pullRequests(): { url: string; task: Task }[] {
    const rows = this.db.prepare("SELECT task_id, body FROM events WHERE kind = 'artifact' ORDER BY id").all() as unknown as { task_id: string; body: string }[];
    const tasks = new Map(this.list().map((t) => [t.id, t]));
    const seen = new Map<string, { url: string; task: Task }>();
    for (const r of rows) {
      const url = parseArtifact(r.body).url;
      const task = tasks.get(r.task_id);
      if (task && isPullRequest(url)) seen.set(normalizeUrl(url), { url, task });
    }
    return [...seen.values()];
  }

  awaitingMerge(id: string): boolean {
    const url = this.pullRequest(id);
    if (!url) return false;
    const key = normalizeUrl(url);
    const cached = this.db.prepare("SELECT status FROM pr_status WHERE url = ?").get(key);
    if (cached && JSON.parse(String(cached.status)).state === "merged") return false;
    const last = this.db.prepare("SELECT body FROM events WHERE task_id = ? AND kind = 'merge' ORDER BY id DESC LIMIT 1").get(id);
    const decision = last && parseMerge(String(last.body));
    return !(decision?.outcome === "merged" && normalizeUrl(decision.url) === key);
  }

  pullRequest(id: string): string | null {
    const rows = this.db.prepare("SELECT body FROM events WHERE task_id = ? AND kind = 'artifact' ORDER BY id DESC").all(id) as unknown as { body: string }[];
    for (const r of rows) {
      const url = r.body.slice(r.body.lastIndexOf(" ") + 1);
      if (isPullRequest(url)) return url;
    }
    return null;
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
    const status: Status = task.assignee ? "in_progress" : "backlog";
    this.db.prepare("UPDATE tasks SET status = ?, last_update = ?, updated_at = ? WHERE id = ?").run(status, message, now(), id);
    this.log(id, actor, "answer", message);
    return this.get(id);
  }

  createPoll(actor: string, taskId: string, question: string, options: string[], multi = false): Poll {
    this.get(taskId);
    const q = question.trim();
    if (!q) throw new StoreError("question is required");
    const opts = options.map((o) => o.trim()).filter(Boolean);
    if (opts.length < 2) throw new StoreError("a poll needs at least 2 options");
    if (new Set(opts).size !== opts.length) throw new StoreError("poll options must be distinct");
    if (this.openPoll(taskId)) throw new StoreError(`task ${taskId} already has an open poll`);
    const id = newId();
    this.db.prepare("INSERT INTO polls (id, task_id, actor, question, options, multi, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?)")
      .run(id, taskId, actor, q, JSON.stringify(opts), multi ? 1 : 0, now());
    this.db.prepare("UPDATE tasks SET status = 'blocked', last_update = ?, updated_at = ? WHERE id = ?").run(q, now(), taskId);
    this.log(taskId, actor, "poll", `${id} ${q}`);
    return this.getPoll(id);
  }

  getPoll(id: string): Poll {
    const row = this.db.prepare("SELECT * FROM polls WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    if (!row) throw new StoreError(`poll ${id} not found`);
    return this.hydratePoll(row);
  }

  polls(taskId: string): Poll[] {
    this.get(taskId);
    return (this.db.prepare("SELECT * FROM polls WHERE task_id = ? ORDER BY created_at").all(taskId) as Record<string, unknown>[]).map((r) => this.hydratePoll(r));
  }

  openPoll(taskId: string): Poll | null {
    const row = this.db.prepare("SELECT * FROM polls WHERE task_id = ? AND status = 'open' ORDER BY created_at DESC LIMIT 1").get(taskId) as Record<string, unknown> | undefined;
    return row ? this.hydratePoll(row) : null;
  }

  vote(voter: string, pollId: string, options: number[]): Poll {
    const poll = this.getPoll(pollId);
    if (poll.status !== "open") throw new StoreError(`poll ${pollId} is closed`);
    const picks = [...new Set(options)];
    if (picks.some((o) => !Number.isInteger(o) || o < 0 || o >= poll.options.length)) throw new StoreError("invalid poll option");
    if (!poll.multi && picks.length > 1) throw new StoreError("poll allows a single choice");
    this.db.prepare("DELETE FROM poll_votes WHERE poll_id = ? AND voter = ?").run(pollId, voter);
    const ins = this.db.prepare("INSERT INTO poll_votes (poll_id, voter, option, created_at) VALUES (?, ?, ?, ?)");
    for (const o of picks) ins.run(pollId, voter, o, now());
    return this.getPoll(pollId);
  }

  // The result is the voted options by count; without votes the closer must pick, so closing an empty poll is refused.
  closePoll(actor: string, pollId: string): Poll {
    const poll = this.getPoll(pollId);
    if (poll.status !== "open") throw new StoreError(`poll ${pollId} is already closed`);
    const counts = poll.options.map((_, i) => poll.votes.filter((v) => v.option === i).length);
    const voted = counts.map((n, i) => ({ n, i })).filter((c) => c.n > 0).sort((a, b) => b.n - a.n || a.i - b.i);
    if (!voted.length) throw new StoreError("no votes yet");
    const chosen = poll.multi ? voted : voted.filter((c) => c.n === voted[0]!.n);
    const result = chosen.map((c) => poll.options[c.i]!).join(", ");
    const ts = now();
    this.db.prepare("UPDATE polls SET status = 'closed', result = ?, closed_at = ? WHERE id = ?").run(result, ts, pollId);
    const task = this.get(poll.task_id);
    if (task.status === "blocked") {
      this.db.prepare("UPDATE tasks SET status = ?, last_update = ?, updated_at = ? WHERE id = ?").run(task.assignee ? "in_progress" : "backlog", result, ts, poll.task_id);
    }
    this.log(poll.task_id, actor, "answer", `poll ${pollId}: ${result}`);
    return this.getPoll(pollId);
  }

  private hydratePoll(row: Record<string, unknown>): Poll {
    const votes = this.db.prepare("SELECT voter, option FROM poll_votes WHERE poll_id = ? ORDER BY created_at").all(String(row.id)) as unknown as Poll["votes"];
    return {
      id: String(row.id), task_id: String(row.task_id), actor: String(row.actor), question: String(row.question),
      options: JSON.parse(String(row.options)) as string[], multi: Number(row.multi) === 1, status: row.status as Poll["status"],
      votes, result: (row.result as string | null) ?? null, created_at: String(row.created_at), closed_at: (row.closed_at as string | null) ?? null,
    };
  }

  board(): BoardTask[] {
    const tasks = this.list();
    const artifacts = this.db.prepare("SELECT task_id, body FROM events WHERE kind = 'artifact' ORDER BY id")
      .all() as unknown as { task_id: string; body: string }[];
    const byTask = new Map<string, Artifact[]>();
    for (const a of artifacts) byTask.set(a.task_id, [...(byTask.get(a.task_id) ?? []), parseArtifact(a.body)]);
    const prs = this.prStatuses();
    const merges = new Map<string, MergeDecision | null>();
    const mergeTimes = new Map<string, string>();
    for (const m of this.db.prepare("SELECT task_id, body, created_at FROM events WHERE kind = 'merge' ORDER BY id").all() as unknown as { task_id: string; body: string; created_at: string }[]) {
      merges.set(m.task_id, parseMerge(m.body));
      mergeTimes.set(m.task_id, m.created_at);
    }
    const withStatus = (id: string, a: Artifact) => {
      const url = normalizeUrl(a.url);
      const pr = prs.get(url) ?? null;
      const merge = merges.get(id);
      const same = merge && normalizeUrl(merge.url) === url;
      const conflictReason = same && /\bconflicts?\b|conflicting|cannot be cleanly created/i.test(merge.reason ?? "");
      const conflicts = pr?.state !== "merged" && pr?.state !== "closed" && !(same && merge.outcome === "merged") &&
        (pr?.mergeability === "conflicts" || !!(conflictReason && (!pr || pr.mergeability === "unknown" || pr.fetched_at <= mergeTimes.get(id)!)));
      return { ...a, pr, ...(conflicts ? { conflicts } : {}) };
    };
    const questions = new Map(this.openQuestions().map((q) => [q.task_id, q.body]));
    const polls = new Map(this.openPolls().map((p) => [p.task_id, p]));
    const dependsOn = new Map<string, string[]>();
    const blockedBy = new Map<string, string[]>();
    for (const d of this.db.prepare(`SELECT d.task_id, d.prerequisite, t.status FROM task_dependencies d JOIN tasks t ON t.id = d.prerequisite
      ORDER BY t.position, t.created_at`).all() as unknown as { task_id: string; prerequisite: string; status: Status }[]) {
      dependsOn.set(d.task_id, [...(dependsOn.get(d.task_id) ?? []), d.prerequisite]);
      if (d.status !== "done") blockedBy.set(d.task_id, [...(blockedBy.get(d.task_id) ?? []), d.prerequisite]);
    }
    const sessions = new Map<string, Session>();
    for (const s of this.db.prepare("SELECT * FROM sessions ORDER BY started_at").all() as unknown as Session[]) {
      const prev = sessions.get(s.task_id);
      if (!prev || prev.status === "exited") sessions.set(s.task_id, s);
    }
    return tasks.map((t) => {
      const arts = dedupeArtifacts(byTask.get(t.id) ?? []).map(a => withStatus(t.id, a));
      const session = sessions.get(t.id) ?? null;
      const conflicting = arts.find(a => a.conflicts && isPullRequest(a.url));
      const conflict_resolution = !conflicting ? null
        : session && session.status !== "exited" ? "resolving"
        : (({ count, retry }) => count >= MAX_AUTO_RESOLVE_ATTEMPTS && !retry)(this.autoResolveAttempts(t.id, conflicting.url, conflicting.pr?.base_oid ?? null)) ? "manual"
        : null;
      return {
        ...t, depends_on: dependsOn.get(t.id) ?? [], blocked_by: blockedBy.get(t.id) ?? [], auto_merge_effective: this.autoMerge(t), artifacts: arts, merge: merges.get(t.id) ?? null, question: questions.get(t.id) ?? null, poll: t.status === "blocked" ? polls.get(t.id) ?? null : null, session, conflict_resolution,
      };
    });
  }

  rootOf(id: string): string {
    let t = this.get(id);
    while (t.parent_id) t = this.get(t.parent_id);
    return t.id;
  }

  createSession(taskId: string, cwd: string, opts: { parentId?: string | null; agent?: Agent; model?: string | null; conversationId?: string | null; actor?: string; resolving?: boolean } = {}): Session {
    this.get(taskId);
    const parentId = opts.parentId ?? null;
    const agent: Agent = opts.agent ?? "claude";
    if (parentId) this.getSession(parentId);
    if (!AGENTS.includes(agent)) throw new StoreError(`unknown agent ${String(agent)}; expected ${AGENTS.join(" or ")}`);
    const id = newId();
    this.db.prepare("INSERT INTO sessions (id, task_id, parent_id, agent, model, conversation_id, actor, status, cwd, started_at, resolving) VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)")
      .run(id, taskId, parentId, agent, opts.model ?? null, opts.conversationId ?? null, opts.actor ?? `agent:${id}`, cwd, now(), opts.resolving ? 1 : 0);
    return this.getSession(id);
  }

  agentGraph(): AgentGraph {
    const nodes = this.db.prepare("SELECT * FROM sessions ORDER BY rowid").all() as unknown as Session[];
    const edges = nodes.filter((s) => s.parent_id).map((s) => ({ from: s.parent_id as string, to: s.id }));
    return { nodes, edges };
  }

  getSession(id: string): Session {
    const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Session | undefined;
    if (!row) throw new StoreError(`session ${id} not found`);
    return row;
  }

  findSession(id: string): Session | null {
    return (this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Session | undefined) ?? null;
  }

  activeSessions(): Session[] {
    return this.db.prepare("SELECT * FROM sessions WHERE status != 'exited' ORDER BY started_at").all() as unknown as Session[];
  }

  setSessionCwd(id: string, cwd: string) {
    this.db.prepare("UPDATE sessions SET cwd = ? WHERE id = ?").run(cwd, id);
  }

  setSessionPid(id: string, pid: number) {
    this.db.prepare("UPDATE sessions SET pid = ? WHERE id = ?").run(pid, id);
  }

  setSessionStatus(id: string, status: SessionStatus, exitCode?: number | null, reason?: ExitReason): Session {
    this.getSession(id);
    const ended = status === "exited" ? now() : null;
    this.db.prepare("UPDATE sessions SET status = ?, exit_code = COALESCE(?, exit_code), exit_reason = COALESCE(?, exit_reason), ended_at = COALESCE(?, ended_at) WHERE id = ?")
      .run(status, exitCode ?? null, status === "exited" ? reason ?? null : null, ended, id);
    return this.getSession(id);
  }

  openPolls(): Poll[] {
    return (this.db.prepare("SELECT * FROM polls WHERE status = 'open'").all() as Record<string, unknown>[]).map((r) => this.hydratePoll(r));
  }

  logGitAction(projectId: string, actor: string, action: string, body: string, ok: boolean): void {
    this.getProject(projectId);
    this.db.prepare("INSERT INTO git_events (project_id, actor, action, body, ok, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(projectId, actor, action, body, ok ? 1 : 0, now());
  }

  gitEvents(projectId: string, limit = 50): GitEvent[] {
    const rows = this.db.prepare("SELECT * FROM git_events WHERE project_id = ? ORDER BY id DESC LIMIT ?").all(projectId, limit) as unknown as (Omit<GitEvent, "ok"> & { ok: number })[];
    return rows.map((r) => ({ ...r, ok: r.ok === 1 }));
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

  // Parent first, so callers can report the root and its subtasks separately.
  subtree(id: string): Task[] {
    const root = this.get(id);
    const out: Task[] = [root];
    for (let i = 0; i < out.length; i++) out.push(...this.list({ parent_id: out[i]!.id }));
    return out;
  }

  assertDeletable(id: string): Task[] {
    const tasks = this.subtree(id);
    const ids = new Set(tasks.map((t) => t.id));
    const live = this.activeSessions().find((s) => ids.has(s.task_id));
    if (live) {
      const where = live.task_id === id ? "" : ` on subtask ${live.task_id}`;
      throw new StoreError(`task ${id} has a running session (${live.id}${where}); stop it first`);
    }
    return tasks;
  }

  // Deleting removes the whole subtree with its history; running sessions must be stopped first.
  delete(actor: string, id: string, notes: string[] = []): { deleted: string[] } {
    return this.transaction(() => {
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
        this.log(dependent, actor, "update", rest.length ? `runs after ${rest.map((d) => "#" + d).join(", ")}` : "runs in any order");
      }
      del("events WHERE task_id IN (%)");
      del("tasks WHERE id IN (%)");
      const [root, ...children] = tasks as [Task, ...Task[]];
      if (root.project_id) {
        const body = [`deleted task ${root.id} "${root.title}"`, children.length ? `with ${children.length} subtask${children.length === 1 ? "" : "s"}: ${children.map((c) => c.id).join(", ")}` : "", ...notes].filter(Boolean).join("; ");
        this.logGitAction(root.project_id, actor, "delete-task", body, true);
      }
      return { deleted: ids };
    });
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

  private log(taskId: string, actor: string, kind: EventKind, body: string): number {
    return Number(this.db.prepare("INSERT INTO events (task_id, actor, kind, body, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(taskId, actor, kind, body, now()).lastInsertRowid);
  }
}
