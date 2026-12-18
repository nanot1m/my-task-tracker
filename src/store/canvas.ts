import type { DatabaseSync } from "node:sqlite";
import { now } from "./db.js";
import { StoreError } from "./types.js";
import type { Canvas, CanvasDocument, ChatSession } from "./types.js";
import type { Store } from "../store.js";

export class CanvasStore {
  constructor(private db: DatabaseSync, private store: Store) {}

  getCanvas(projectId: string): Canvas {
    this.store.getProject(projectId);
    const row = this.db.prepare("SELECT document, updated_at FROM canvases WHERE project_id = ?").get(projectId) as
      | { document: string; updated_at: string } | undefined;
    if (!row) return { project_id: projectId, document: {}, updated_at: null };
    return { project_id: projectId, document: JSON.parse(row.document) as CanvasDocument, updated_at: row.updated_at };
  }

  putCanvas(projectId: string, document: CanvasDocument): Canvas {
    this.store.getProject(projectId);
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
    this.store.getProject(projectId);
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
}
