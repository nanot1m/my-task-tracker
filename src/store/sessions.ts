import type { DatabaseSync } from "node:sqlite";
import { newId, now } from "./db.js";
import { AGENTS, StoreError } from "./types.js";
import type { Agent, AgentGraph, ExitReason, Session, SessionStatus } from "./types.js";
import type { Store } from "../store.js";

export class SessionStore {
  constructor(private db: DatabaseSync, private store: Store) {}

  sessionsForTask(taskId: string): Session[] {
    this.store.get(taskId);
    return this.db.prepare("SELECT * FROM sessions WHERE task_id = ? ORDER BY started_at").all(taskId) as unknown as Session[];
  }

  createSession(taskId: string, cwd: string, opts: { parentId?: string | null; agent?: Agent; model?: string | null; conversationId?: string | null; actor?: string; resolving?: boolean } = {}): Session {
    this.store.get(taskId);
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

  setSessionPid(id: string, pid: number, logPath: string | null = null) {
    this.db.prepare("UPDATE sessions SET pid = ?, log_path = COALESCE(?, log_path) WHERE id = ?").run(pid, logPath, id);
  }

  setSessionStatus(id: string, status: SessionStatus, exitCode?: number | null, reason?: ExitReason): Session {
    this.getSession(id);
    const ended = status === "exited" ? now() : null;
    this.db.prepare("UPDATE sessions SET status = ?, exit_code = COALESCE(?, exit_code), exit_reason = COALESCE(?, exit_reason), ended_at = COALESCE(?, ended_at) WHERE id = ?")
      .run(status, exitCode ?? null, status === "exited" ? reason ?? null : null, ended, id);
    return this.getSession(id);
  }
}
