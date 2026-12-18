import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./db.js";
import type { Agent, Task } from "./types.js";
import type { Store } from "../store.js";

export class SchedulingQueue {
  constructor(private db: DatabaseSync, private store: Store) {}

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

  enqueue(actor: string, id: string, automatic: boolean, options: { agent?: Agent; model?: string; parent?: string | null }) {
    return transaction(this.db, () => {
      const t = this.store.get(id);
      if (automatic && (t.status !== "todo" || t.assignee || this.store.sessionsForTask(id).length)) return false;
      if (t.status !== "in_progress" && !this.store.unfinishedChildren(id).length) this.store.setStatus(actor, id, "in_progress");
      this.db.prepare("INSERT OR IGNORE INTO scheduling(task_id, automatic, options) VALUES (?, ?, ?)")
        .run(id, Number(automatic), JSON.stringify(options));
      return true;
    });
  }

  // A queued leaf sits in In progress only because of its pending launch, so cancelling returns it to Backlog.
  dequeue(actor: string, id: string): Task {
    return transaction(this.db, () => {
      const t = this.store.get(id);
      if (t.status === "in_progress" && !t.assignee && !this.store.unfinishedChildren(id).length) return this.store.setStatus(actor, id, "backlog", "launch cancelled");
      this.db.prepare("DELETE FROM scheduling WHERE task_id = ?").run(id);
      this.store.update(actor, id, "launch cancelled");
      return this.store.get(id);
    });
  }

  // A task that already ran is picked up again only after a human puts it back in Todo.
  humanReady(id: string): boolean {
    if (!this.store.sessionsForTask(id).length) return true;
    const event = this.db.prepare(`SELECT actor FROM events WHERE task_id = ? AND
      (kind IN ('released', 'answer') OR (kind = 'status' AND body LIKE 'todo%')) ORDER BY id DESC LIMIT 1`).get(id);
    return String(event?.actor ?? "").startsWith("human:");
  }

  pickup(id: string): boolean {
    return transaction(this.db, () => {
      const t = this.store.get(id);
      if (t.status !== "todo" || t.assignee || !this.store.ready(id) || !this.humanReady(id) || this.store.unfinishedChildren(id).length) return false;
      const options = this.scheduling(id)?.options ?? {};
      this.store.setStatus("system", id, "in_progress");
      return this.reserveLaunch(id, options);
    });
  }

  reserveLaunch(id: string, options: object = {}): boolean {
    return this.db.prepare(`INSERT INTO scheduling(task_id, automatic, options, attempted)
      SELECT id, 0, ?, 1 FROM tasks WHERE id = ? AND status = 'in_progress' AND assignee IS NULL
      ON CONFLICT(task_id) DO UPDATE SET attempted = 1 WHERE attempted = 0`).run(JSON.stringify(options), id).changes === 1;
  }
}
