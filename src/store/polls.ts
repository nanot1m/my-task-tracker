import type { DatabaseSync } from "node:sqlite";
import { log, newId, now } from "./db.js";
import { StoreError } from "./types.js";
import type { Poll } from "./types.js";
import type { Store } from "../store.js";

export class PollStore {
  constructor(private db: DatabaseSync, private store: Store) {}

  createPoll(actor: string, taskId: string, question: string, options: string[], multi = false): Poll {
    this.store.get(taskId);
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
    log(this.db, taskId, actor, "poll", `${id} ${q}`);
    return this.getPoll(id);
  }

  getPoll(id: string): Poll {
    const row = this.db.prepare("SELECT * FROM polls WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    if (!row) throw new StoreError(`poll ${id} not found`);
    return this.hydratePoll(row);
  }

  polls(taskId: string): Poll[] {
    this.store.get(taskId);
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
    const task = this.store.get(poll.task_id);
    if (task.status === "blocked") {
      this.db.prepare("UPDATE tasks SET status = ?, last_update = ?, updated_at = ? WHERE id = ?").run(task.assignee ? "in_progress" : "backlog", result, ts, poll.task_id);
    }
    log(this.db, poll.task_id, actor, "answer", `poll ${pollId}: ${result}`);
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

  openPolls(): Poll[] {
    return (this.db.prepare("SELECT * FROM polls WHERE status = 'open'").all() as Record<string, unknown>[]).map((r) => this.hydratePoll(r));
  }
}
