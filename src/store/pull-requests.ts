import type { DatabaseSync } from "node:sqlite";
import { log, now } from "./db.js";
import { StoreError } from "./types.js";
import type { CachedPrStatus, Event, MergeDecision, MergeOutcome, PrStatus, Task } from "./types.js";
import type { Store } from "../store.js";

export const normalizeUrl = (url: string) => url.trim().replace(/\/+$/, "").replace(/^https?:\/\/[^/]+/i, (h) => h.toLowerCase());
export type Artifact = { label: string | null; url: string; actor: string; created_at: string };
export type ArtifactRow = { kind: string; body: string; actor: string; created_at: string };
export const ARTIFACT_KINDS = "kind IN ('artifact', 'artifact_removed')";
export const parseArtifact = (body: string): { label: string | null; url: string } => {
  const i = body.lastIndexOf(" ");
  return i === -1 ? { label: null, url: body } : { label: body.slice(0, i), url: body.slice(i + 1) };
};
// Replays add/remove events in order: the first add keeps actor and time, the latest add wins the label, a removal drops the entry.
export const collectArtifacts = (rows: ArtifactRow[]): Artifact[] => {
  const seen = new Map<string, Artifact>();
  for (const r of rows) {
    if (r.kind === "artifact_removed") { seen.delete(normalizeUrl(r.body)); continue; }
    const { label, url } = parseArtifact(r.body);
    const key = normalizeUrl(url);
    const prev = seen.get(key);
    seen.set(key, prev ? { ...prev, label: label ?? prev.label } : { label, url, actor: r.actor, created_at: r.created_at });
  }
  return [...seen.values()];
};
export const mergeBody = (d: MergeDecision): string => {
  const head = d.auto ? "auto-merge" : "merge";
  if (d.outcome === "merged") return `${d.auto ? "auto-merged" : "merged"} ${d.url}`;
  return `${head} ${d.outcome}: ${d.reason ?? ""} (${d.url})`;
};

export const WAITING_REASON = /^(checks still running|checks not reported yet|GitHub has not computed)/;
export const isWaiting = (d: MergeDecision): boolean => d.outcome === "skipped" && WAITING_REASON.test(d.reason ?? "");

export const parseMerge = (body: string): MergeDecision | null => {
  const merged = /^(auto-)?merged (\S+)$/.exec(body);
  if (merged) return { outcome: "merged", auto: !!merged[1], reason: null, url: merged[2]! };
  const m = /^(auto-)?merge (skipped|failed): (.*) \((\S+)\)$/s.exec(body);
  if (!m) return null;
  return { outcome: m[2] as MergeOutcome, auto: !!m[1], reason: m[3]!, url: m[4]! };
};

export const isPullRequest = (url: string) => /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/.test(url);

export class PullRequestStore {
  constructor(private db: DatabaseSync, private store: Store) {}

  recordMerge(actor: string, id: string, decision: MergeDecision): Task {
    this.store.get(id);
    const body = mergeBody(decision);
    this.db.prepare("UPDATE tasks SET last_update = ?, updated_at = ? WHERE id = ?").run(body, now(), id);
    log(this.db, id, actor, "merge", body);
    return this.store.get(id);
  }

  recordConflict(actor: string, id: string, body: string): Task {
    this.store.get(id);
    this.db.prepare("UPDATE tasks SET last_update = ?, updated_at = ? WHERE id = ?").run(body, now(), id);
    log(this.db, id, actor, "conflict", body);
    return this.store.get(id);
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
    for (const task of this.store.list()) {
      if (!["in_review", "done"].includes(task.status) || !this.store.autoMerge(task) || this.manuallyDone(task.id)) continue;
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
    return this.store.get(id).status === "done" && event?.kind === "manual_done";
  }

  addArtifact(actor: string, id: string, url: string, label?: string): Task {
    const task = this.store.get(id);
    if (!url.trim() || /\s/.test(url.trim())) throw new StoreError("artifact url or path must be a single token without whitespace");
    url = url.trim();
    label = label?.trim() || undefined;
    const existing = this.artifacts(id).find((a) => normalizeUrl(a.url) === normalizeUrl(url));
    if (existing && (!label || existing.label === label)) return task;
    this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now(), id);
    log(this.db, id, actor, "artifact", label ? `${label} ${url}` : url);
    if (!existing && isPullRequest(url) && (task.status === "backlog" || task.status === "todo" || task.status === "in_progress")) {
      this.db.prepare("UPDATE tasks SET status = 'in_review', last_update = ?, updated_at = ? WHERE id = ?").run(`PR opened: ${url}`, now(), id);
      log(this.db, id, actor, "status", "in_review: pull request opened");
    }
    return this.store.get(id);
  }

  removeArtifact(actor: string, id: string, url: string): Task {
    this.store.get(id);
    const existing = this.artifacts(id).find((a) => normalizeUrl(a.url) === normalizeUrl(url));
    if (!existing) throw new StoreError(`task ${id} has no artifact ${url}`);
    this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now(), id);
    log(this.db, id, actor, "artifact_removed", existing.url);
    return this.store.get(id);
  }

  // When the PR was first attached; the fallback for PR age before GitHub reports created_at.
  artifactAddedAt(id: string, url: string): string {
    return this.artifacts(id).find((a) => normalizeUrl(a.url) === normalizeUrl(url))?.created_at ?? now();
  }

  artifacts(id: string): Artifact[] {
    const rows = this.db.prepare(`SELECT kind, body, actor, created_at FROM events WHERE task_id = ? AND ${ARTIFACT_KINDS} ORDER BY id`).all(id) as unknown as ArtifactRow[];
    return collectArtifacts(rows);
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
    const seen = new Map<string, { url: string; task: Task }>();
    for (const task of this.store.list()) {
      for (const a of this.artifacts(task.id)) if (isPullRequest(a.url)) seen.set(normalizeUrl(a.url), { url: a.url, task });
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
    return this.artifacts(id).findLast((a) => isPullRequest(a.url))?.url ?? null;
  }
}
