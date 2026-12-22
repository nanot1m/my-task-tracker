import type { DatabaseSync } from "node:sqlite";
import { ProjectRow, hydrateProject, newId, now } from "./db.js";
import { LIMIT_KEYS, LIMIT_RANGE, StoreError } from "./types.js";
import type { GitEvent, Limits, Project } from "./types.js";
import type { Store } from "../store.js";

export class ProjectStore {
  constructor(private db: DatabaseSync, private store: Store) {}

  addProject(name: string, path: string): Project {
    const n = name.trim();
    if (!n) throw new StoreError("project name is required");
    if (!path.startsWith("/")) throw new StoreError("project path must be absolute");
    if (this.findProject(n)) throw new StoreError(`project ${n} already exists`);
    const taken = this.projects().find((p) => p.path === path.replace(/\/+$/, ""));
    if (taken) throw new StoreError(`path already registered as ${taken.name}`);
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

  setPath(id: string, path: string): Project {
    this.getProject(id);
    if (!path.startsWith("/")) throw new StoreError("project path must be absolute");
    const clean = path.replace(/\/+$/, "");
    const taken = this.projects().find((p) => p.id !== id && p.path === clean);
    if (taken) throw new StoreError(`path already registered as ${taken.name}`);
    this.db.prepare("UPDATE projects SET path = ? WHERE id = ?").run(clean, id);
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

  setting(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string | null) {
    if (value === null) this.db.prepare("DELETE FROM settings WHERE key = ?").run(key);
    else this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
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

  logGitAction(projectId: string, actor: string, action: string, body: string, ok: boolean): void {
    this.getProject(projectId);
    this.db.prepare("INSERT INTO git_events (project_id, actor, action, body, ok, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(projectId, actor, action, body, ok ? 1 : 0, now());
  }

  gitEvents(projectId: string, limit = 50): GitEvent[] {
    const rows = this.db.prepare("SELECT * FROM git_events WHERE project_id = ? ORDER BY id DESC LIMIT ?").all(projectId, limit) as unknown as (Omit<GitEvent, "ok"> & { ok: number })[];
    return rows.map((r) => ({ ...r, ok: r.ok === 1 }));
  }
}
