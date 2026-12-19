import { MAX_AUTO_RESOLVE_ATTEMPTS, Store, normalizeUrl, type Session, type Task } from "../store.js";
import type { ConflictResolver } from "../sessions/scheduler.js";
import type { Launcher } from "../sessions/types.js";

export class AutoResolver implements ConflictResolver {
  onResolved: (taskId: string) => void = () => {};

  constructor(private store: Store, private launcher: Pick<Launcher, "launch">) {}

  // Oldest PR first; skip reasons are recorded once per change.
  candidates(record: boolean): Task[] {
    const review = this.store.list({ status: "in_review" });
    if (!review.length) return [];
    const ids = new Set(review.map(t => t.id));
    const active = new Set(this.store.activeSessions().map(s => s.task_id));
    const out: { task: Task; opened: string }[] = [];
    for (const t of this.store.board().filter(t => ids.has(t.id))) {
      const art = t.artifacts.find(a => a.conflicts && a.url === this.store.pullRequest(t.id));
      if (!art || !t.project_id || !this.store.getProject(t.project_id).auto_resolve) continue;
      const base = art.pr?.base_oid ?? null;
      const attempts = this.store.autoResolveAttempts(t.id, art.url, base);
      const skip =
        t.assignee && !t.assignee.startsWith("agent:") ? `${t.assignee.slice(t.assignee.indexOf(":") + 1)} is assigned`
        : art.pr?.state === "draft" ? "PR is a draft"
        : active.has(t.id) ? "a session is already running"
        : attempts.retry ? null
        : attempts.count >= MAX_AUTO_RESOLVE_ATTEMPTS ? "needs manual conflict resolution"
        : attempts.count && !attempts.triggered ? "waiting for a new master commit"
        : null;
      if (!skip) { out.push({ task: t, opened: art.pr?.created_at ?? this.store.artifactAddedAt(t.id, art.url) }); continue; }
      const body = `auto-resolve skipped: ${skip} (${art.url})`;
      if (record && this.store.lastConflictEvent(t.id)?.body !== body) this.store.recordConflict("system", t.id, body);
    }
    return out.sort((a, b) => a.opened.localeCompare(b.opened)).map(o => o.task);
  }

  start(taskId: string): Session | null {
    const url = this.store.pullRequest(taskId)!;
    const base = this.store.prStatuses().get(normalizeUrl(url))?.base_oid ?? "unknown";
    this.store.recordConflict("system", taskId, `auto-resolve started (base ${base}) ${url}`);
    try {
      return this.launcher.launch(taskId, { onResolved: () => this.onResolved(taskId) }) as Session;
    } catch (e) {
      this.store.recordConflict("system", taskId, `auto-resolve failed: ${e instanceof Error ? e.message : String(e)} (${url})`);
      return null;
    }
  }
}
