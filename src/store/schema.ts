import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { log, now, transaction } from "./db.js";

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
  resolving INTEGER NOT NULL DEFAULT 0,
  log_path TEXT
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
CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  document TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, name)
);
CREATE TABLE IF NOT EXISTS workflow_versions (
  workflow_id TEXT NOT NULL REFERENCES workflows(id),
  version INTEGER NOT NULL,
  document TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (workflow_id, version)
);
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, name)
);
CREATE TABLE IF NOT EXISTS project_skills (
  project_id TEXT NOT NULL REFERENCES projects(id),
  skill TEXT NOT NULL,
  PRIMARY KEY (project_id, skill)
);
CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  workflow_id TEXT NOT NULL,
  workflow_name TEXT NOT NULL,
  version INTEGER NOT NULL,
  document TEXT NOT NULL,
  actor TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'running',
  current TEXT,
  iterations TEXT NOT NULL DEFAULT '{}',
  outputs TEXT NOT NULL DEFAULT '{}',
  message TEXT,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS workflow_runs_task ON workflow_runs(task_id);
CREATE TABLE IF NOT EXISTS workflow_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  node TEXT NOT NULL,
  type TEXT NOT NULL,
  label TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  session_id TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  outcome TEXT,
  detail TEXT,
  result TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS workflow_steps_run ON workflow_steps(run_id);
CREATE TABLE IF NOT EXISTS hook_runs (key TEXT PRIMARY KEY, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

const migrateOnce = (db: DatabaseSync, name: string, apply: () => void) =>
  transaction(db, () => {
    if (db.prepare("SELECT 1 FROM migrations WHERE name = ?").get(name)) return;
    apply();
    db.prepare("INSERT INTO migrations (name, applied_at) VALUES (?, ?)").run(name, now());
  });

export function openDatabase(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  const columns = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  if (!columns("projects").includes("auto_merge")) db.exec("ALTER TABLE projects ADD COLUMN auto_merge INTEGER NOT NULL DEFAULT 0");
  if (!columns("projects").includes("auto_resolve")) db.exec("ALTER TABLE projects ADD COLUMN auto_resolve INTEGER NOT NULL DEFAULT 1");
  if (!columns("projects").includes("reserve_chat_slot")) db.exec("ALTER TABLE projects ADD COLUMN reserve_chat_slot INTEGER NOT NULL DEFAULT 0");
  if (!columns("chat_sessions").includes("planner")) db.exec("ALTER TABLE chat_sessions ADD COLUMN planner TEXT");
  if (!columns("projects").includes("codex_model")) db.exec("ALTER TABLE projects ADD COLUMN codex_model TEXT");
  if (!columns("projects").includes("auto_update_main")) db.exec("ALTER TABLE projects ADD COLUMN auto_update_main INTEGER NOT NULL DEFAULT 1");
  if (!columns("projects").includes("update_command")) db.exec("ALTER TABLE projects ADD COLUMN update_command TEXT");
  if (!columns("tasks").includes("project_id")) db.exec("ALTER TABLE tasks ADD COLUMN project_id TEXT REFERENCES projects(id)");
  if (!columns("tasks").includes("auto_merge")) db.exec("ALTER TABLE tasks ADD COLUMN auto_merge INTEGER");
  if (!columns("projects").includes("default_workflow_id")) db.exec("ALTER TABLE projects ADD COLUMN default_workflow_id TEXT REFERENCES workflows(id)");
  if (!columns("tasks").includes("hooks")) db.exec("ALTER TABLE tasks ADD COLUMN hooks TEXT NOT NULL DEFAULT '[]'");
  if (!columns("tasks").includes("workflow_id")) db.exec("ALTER TABLE tasks ADD COLUMN workflow_id TEXT REFERENCES workflows(id)");
  if (!columns("tasks").includes("agent")) db.exec("ALTER TABLE tasks ADD COLUMN agent TEXT");
  if (!columns("tasks").includes("model")) db.exec("ALTER TABLE tasks ADD COLUMN model TEXT");
  if (!columns("tasks").includes("type")) db.exec("ALTER TABLE tasks ADD COLUMN type TEXT NOT NULL DEFAULT 'task'");
  if (!columns("tasks").includes("source_url")) db.exec("ALTER TABLE tasks ADD COLUMN source_url TEXT");
  if (!columns("tasks").includes("source_id")) {
    db.exec("ALTER TABLE tasks ADD COLUMN source_id TEXT");
    db.exec("CREATE INDEX IF NOT EXISTS tasks_source ON tasks(source_id)");
  }
  if (!columns("sessions").includes("parent_id")) db.exec("ALTER TABLE sessions ADD COLUMN parent_id TEXT REFERENCES sessions(id)");
  if (!columns("sessions").includes("agent")) db.exec("ALTER TABLE sessions ADD COLUMN agent TEXT NOT NULL DEFAULT 'claude'");
  if (!columns("sessions").includes("model")) db.exec("ALTER TABLE sessions ADD COLUMN model TEXT");
  if (!columns("sessions").includes("conversation_id")) db.exec("ALTER TABLE sessions ADD COLUMN conversation_id TEXT");
  if (!columns("sessions").includes("actor")) db.exec("ALTER TABLE sessions ADD COLUMN actor TEXT NOT NULL DEFAULT ''");
  if (!columns("sessions").includes("exit_reason")) db.exec("ALTER TABLE sessions ADD COLUMN exit_reason TEXT");
  if (!columns("sessions").includes("resolving")) db.exec("ALTER TABLE sessions ADD COLUMN resolving INTEGER NOT NULL DEFAULT 0");
  if (!columns("sessions").includes("log_path")) db.exec("ALTER TABLE sessions ADD COLUMN log_path TEXT");
  db.exec("UPDATE sessions SET actor = 'agent:' || id WHERE actor = ''");
  if (!columns("tasks").includes("position")) {
    db.exec("ALTER TABLE tasks ADD COLUMN position REAL NOT NULL DEFAULT 0");
    db.exec(`UPDATE tasks SET position = (SELECT COUNT(*) FROM tasks o WHERE o.status = tasks.status
      AND (o.created_at < tasks.created_at OR (o.created_at = tasks.created_at AND o.rowid <= tasks.rowid)))`);
  }
  db.exec(`CREATE TRIGGER IF NOT EXISTS move_to_column_bottom AFTER UPDATE OF status ON tasks
    WHEN NEW.status != OLD.status BEGIN
      UPDATE tasks SET position = (SELECT COALESCE(MAX(position), 0) + 1 FROM tasks WHERE status = NEW.status AND id != NEW.id) WHERE id = NEW.id;
    END`);
  migrateOnce(db, "backlog", () => {
    // Todo becomes the automatic-pickup column, so pre-existing unassigned Todo work must not launch on upgrade.
    const ts = now();
    const ids = (db.prepare("SELECT id FROM tasks WHERE status = 'todo' AND assignee IS NULL").all() as { id: string }[]).map((r) => r.id);
    for (const id of ids) {
      db.prepare("UPDATE tasks SET status = 'backlog', updated_at = ? WHERE id = ?").run(ts, id);
      log(db, id, "system", "status", "backlog: moved from Todo during upgrade; move it back to Todo when it is ready for pickup");
    }
  });
  return db;
}
