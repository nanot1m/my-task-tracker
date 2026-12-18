import { realpathSync } from "node:fs";
import { Store, StoreError } from "../store.js";
import { cleanupTask, errText, fastForwardDefault, findTask, finished, isGitRepo, prMerged, runSweep, type CleanupConfig, type SweepResult } from "../sessions/cleanup.js";

export class Cleaner {
  private last: number;
  private pending = new Set<string>();

  constructor(private store: Store, private cfg: CleanupConfig, private onChange: () => void = () => {}) {
    this.last = store.lastEventId();
  }

  tick(): string[] {
    for (const e of this.store.eventsAfter(this.last)) {
      this.last = e.id;
      if ((e.kind === "status" || e.kind === "manual_done") && /^(done|cancelled)(:|$)/.test(e.body)) this.pending.add(e.task_id);
    }
    if (!this.pending.size) return [];
    const busy = new Set(this.store.activeSessions().map((s) => s.task_id));
    const cleaned: string[] = [];
    for (const id of [...this.pending]) {
      const task = findTask(this.store, id);
      if (!task || !finished(task.status)) { this.pending.delete(id); continue; }
      if (busy.has(id)) continue;
      this.pending.delete(id);
      if (!task.project_id) continue;
      const project = this.store.getProject(task.project_id);
      if (!isGitRepo(project.path)) continue;
      try {
        const repo = realpathSync(project.path);
        const r = cleanupTask(this.store, repo, id, this.cfg);
        const ff = prMerged(this.store, id) ? fastForwardDefault(repo) : null;
        if (ff) this.store.update("system", id, ff.detail);
        if (r.removed.length || r.errors.length || ff?.updated) cleaned.push(id);
      } catch (e) {
        this.store.update("system", id, `cleanup failed: ${e instanceof StoreError ? e.message : errText(e)}`);
      }
    }
    if (cleaned.length) this.onChange();
    return cleaned;
  }

  sweepAll(): SweepResult[] {
    const results = this.store.projects().map((p) => runSweep(this.store, p, this.cfg));
    if (results.some((r) => r.removed.length)) this.onChange();
    return results;
  }
}
