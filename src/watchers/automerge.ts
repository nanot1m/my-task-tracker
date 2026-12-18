import { Store, isPullRequest } from "../store.js";
import { mergeTaskPr } from "../merge.js";

// Auto-merge needs no human event: it fires as soon as a PR is attached, an agent posts "done" or the checkbox
// is turned on, and poll() keeps retrying every open auto-merge PR until GitHub lets it merge.
export class AutoMerger {
  private last: number;
  private busy = new Set<string>();

  constructor(private store: Store, private onChange: (taskId: string) => void, private onMerged?: (taskId: string) => void) {
    this.last = store.lastEventId();
  }

  tick() {
    const events = this.store.eventsAfter(this.last);
    if (!events.length) return;
    this.last = events.at(-1)!.id;
    for (const e of events) {
      const agentDone = e.kind === "status" && e.body.startsWith("done") && e.actor.startsWith("agent:");
      const enabled = e.kind === "update" && e.body === "auto-merge on";
      const prAdded = e.kind === "artifact" && isPullRequest(e.body.slice(e.body.lastIndexOf(" ") + 1));
      if (!(agentDone || enabled || prAdded) || this.busy.has(e.task_id)) continue;
      const task = this.store.get(e.task_id);
      const url = this.store.pullRequest(task.id);
      if ((enabled && task.status !== "done") || this.store.manuallyDone(task.id) || !this.store.autoMerge(task) || !url) continue;
      this.start(task.id, url);
    }
  }

  poll() {
    for (const { task, url } of this.store.autoMergeCandidates()) {
      if (!this.busy.has(task.id)) this.start(task.id, url, true);
    }
  }

  private start(taskId: string, url: string, retry = false) {
    this.busy.add(taskId);
    mergeTaskPr(this.store, "system", taskId, { auto: true, retry, onMerged: this.onMerged })
      .catch((err) => !this.store.manuallyDone(taskId) && this.store.recordMerge("system", taskId, { outcome: "failed", auto: true, reason: err instanceof Error ? err.message : String(err), url }))
      .finally(() => { this.busy.delete(taskId); this.onChange(taskId); });
  }
}
