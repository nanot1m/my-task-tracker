import { Store, StoreError, type Session, type Task } from "../store.js";
import { assertFree, assertLaunchable, assertModel } from "./guards.js";
import { isSession, type Launched, type LaunchOptions, type Launcher, type SlotPolicy } from "./types.js";

export type QueuedLaunch = Task & { queued: true; slot: string };
type Candidate = { task: Task; reason: string };

export interface ConflictResolver {
  candidates(record: boolean): Task[];
  start(taskId: string): Session | null;
}

export interface SchedulerDeps {
  launcher: Pick<Launcher, "launch">;
  slots: SlotPolicy;
  resolver: ConflictResolver;
  // Chat follow-ups waiting for a slot start ahead of scheduled work; returns how many started.
  startWaitingChats(): number;
  onChange(): void;
}

export class Scheduler {
  private starting = new Set<string>();

  constructor(private store: Store, private deps: SchedulerDeps) {}

  private launchReason(id: string, fallback: string): string {
    const deps = this.store.dependencies(id);
    return deps.length ? `${deps.join(", ")} finished` : fallback;
  }

  // Automatic entries are reachable only through their still-queued goal; a goal waits in its column until every child has finished.
  private queue(expand: boolean): Candidate[] {
    const leaves: Candidate[] = [];
    const verification: Candidate[] = [];
    const visited = new Set<string>();
    const active = new Set(this.store.activeSessions().map(s => s.task_id));
    const visit = (task: Task) => {
      if (visited.has(task.id)) return;
      visited.add(task.id);
      const entry = this.store.scheduling(task.id);
      if (task.assignee || active.has(task.id) || entry?.attempted || !this.store.ready(task.id)) return;
      // Positions are per column, so queued (in_progress) children keep their place ahead of newly ready Todo ones.
      const children = this.store.list({ parent_id: task.id }).sort((a, b) => Number(b.status === "in_progress") - Number(a.status === "in_progress"));
      if (!children.length) {
        leaves.push({ task, reason: this.launchReason(task.id, "queued launch") });
        return;
      }
      const blockers: string[] = [];
      let pending = 0;
      for (const child of children) {
        if (child.status === "done") {
          if (active.has(child.id)) pending++;
          else if (this.store.awaitingMerge(child.id)) blockers.push(child.id + " awaiting confirmed PR merge");
          continue;
        }
        if (child.status === "cancelled") continue;
        pending++;
        if (child.status === "blocked") {
          blockers.push(child.id + " blocked");
        } else if (child.status === "in_progress" && !active.has(child.id)) {
          const last = this.store.sessionsForTask(child.id).at(-1);
          if (last || this.store.scheduling(child.id)?.attempted)
            blockers.push(child.id + (last?.exit_code === 0 ? " ended without completion" : " failed or stopped"));
        }
        if (child.assignee || active.has(child.id)) continue;
        if (this.store.scheduling(child.id)?.automatic) visit(child);
        else if (expand && child.status === "todo" && this.store.ready(child.id) && this.store.enqueue("system", child.id, true, entry?.options ?? {})) visit(this.store.get(child.id));
      }
      const message = blockers.length ? "Verification waiting on " + blockers.sort().join(", ")
        : pending ? `Waiting on ${pending} of ${children.length} subtasks` : null;
      if (!message) {
        verification.push({ task, reason: children.length ? "all subtasks finished" : "queued launch" });
      } else if (expand && task.last_update !== message) {
        this.store.update("system", task.id, message);
        this.deps.onChange();
      }
    };
    for (const task of this.store.list({ status: "in_progress" })) {
      if (!this.store.scheduling(task.id)?.automatic) visit(task);
    }
    for (const task of this.store.queued()) visit(task);
    const pickups: Candidate[] = [];
    for (const stale of this.store.list({ status: "todo" })) {
      const task = this.store.get(stale.id);
      if (task.status !== "todo" || task.assignee || active.has(task.id) || !this.store.ready(task.id) || !this.store.humanReady(task.id)) continue;
      if (!this.store.list({ parent_id: task.id }).length) pickups.push({ task, reason: this.launchReason(task.id, "ready in Todo") });
      else if (expand && !visited.has(task.id)) { this.store.enqueue("system", task.id, false, {}); visit(this.store.get(task.id)); }
    }
    const resolving = this.deps.resolver.candidates(expand).map((task) => ({ task, reason: "PR has conflicts" }));
    return resolving.concat(leaves, verification, pickups);
  }

  schedule(): Session[] {
    // A Run still creating its worktree holds the slot it was granted.
    if (this.starting.size) return [];
    const launched: Session[] = [];
    const chats = this.deps.startWaitingChats();
    let active = this.store.activeSessions();
    for (const { task: t, reason } of this.queue(true)) {
      if (!this.deps.slots.hasSlot(t.id, active)) continue;
      if (t.status === "in_review") {
        const session = this.deps.resolver.start(t.id);
        if (session) { console.log(`scheduled ${t.id} because ${reason}`); launched.push(session); active = this.store.activeSessions(); }
        continue;
      }
      if (!(t.status === "todo" ? this.store.pickup(t.id) : this.store.reserveLaunch(t.id))) continue;
      console.log(`scheduled ${t.id} because ${reason}`);
      this.store.update("system", t.id, `scheduled because ${reason}`);
      try {
        const started = this.deps.launcher.launch(t.id, this.store.scheduling(t.id)?.options);
        if (isSession(started)) launched.push(started);
        active = this.store.activeSessions();
      } catch (e) {
        this.store.update("system", t.id, `could not start agent: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (launched.length || chats) this.deps.onChange();
    return launched;
  }

  waiting(): string[] {
    return this.queue(false).map(c => c.task.id);
  }

  // A queued launch may sit outside the launch order while a dependency or its parent holds it back.
  isQueued(id: string, order = this.waiting()): boolean {
    if (order.includes(id)) return true;
    const task = this.store.get(id);
    if (!this.store.scheduling(id) || task.status === "done" || task.status === "cancelled") return false;
    return !this.store.activeSessions().some((s) => s.task_id === id);
  }

  // Why a queued task has not started; null once it is no longer queued. Never null while queued.
  queuedState(id: string, active = this.store.activeSessions(), order = this.waiting()): string | null {
    if (this.starting.has(id)) return "starting";
    if (!this.isQueued(id, order)) return null;
    const deps = this.store.unmetDependencies(id);
    if (deps.length) return deps.map((d) => `waiting for ${d} ${this.store.get(d).title}`).join(", ");
    const position = order.indexOf(id);
    if (position < 0) return this.store.scheduling(id)?.automatic ? "waiting for parent" : "waiting for a slot";
    return `${this.deps.slots.slotReason(id, active) ?? "waiting for a slot"}, position ${position + 1}`;
  }

  // Why an unassigned Todo task has not started; null outside Todo, when someone holds it, or once it is queued.
  pickupReason(task: Task, active = this.store.activeSessions()): string | null {
    if (task.status !== "todo" || task.assignee || active.some((s) => s.task_id === task.id)) return null;
    const deps = this.store.unmetDependencies(task.id);
    if (deps.length) return `waiting on ${deps.map((id) => "#" + id).join(", ")}`;
    const children = this.store.list({ parent_id: task.id });
    const pending = children.filter((c) => c.status !== "done" && c.status !== "cancelled").length;
    if (pending) return `waiting on ${pending} of ${children.length} subtasks`;
    if (!this.store.humanReady(task.id)) return "ran before · move to Todo again to retry";
    return this.deps.slots.slotReason(task.id, active) ?? "ready for automatic pickup";
  }

  // Explicit Run keeps the direct session response for conflict resolution; a leaf is reserved and started on the next tick
  // so the response does not wait for the worktree, and a full pool queues it instead.
  run(actor: string, id: string, opts: LaunchOptions = {}): Launched | QueuedLaunch {
    if (opts.onResolved) return this.deps.launcher.launch(id, opts);
    if (!this.store.list({ parent_id: id }).length) {
      assertLaunchable(this.store, id, false);
      if (this.starting.has(id) || this.store.activeSessions().some((s) => s.task_id === id)) throw new StoreError(`task ${id} already has a running session`);
      assertModel(opts.model);
      if (this.starting.size || this.deps.slots.slotReason(id) || !this.store.ready(id)) {
        this.store.enqueue(actor, id, false, { agent: opts.agent, model: opts.model, parent: opts.parent });
        const state = this.queuedState(id) ?? "waiting for a slot";
        this.store.update("system", id, `queued, ${state}`);
        this.deps.onChange();
        return { ...this.store.get(id), queued: true, slot: state };
      }
      // In progress without a session is what the scheduler retries, so a start lost to a restart is picked up again.
      if (this.store.get(id).status !== "in_progress") this.store.setStatus(actor, id, "in_progress");
      this.starting.add(id);
      this.store.update("system", id, "starting agent");
      this.deps.onChange();
      setImmediate(() => {
        try {
          this.deps.launcher.launch(id, opts);
        } catch (e) {
          this.store.update("system", id, `could not start agent: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
          // Marks the attempt either way so the scheduler neither retries a failure nor launches twice.
          this.store.reserveLaunch(id);
          this.starting.delete(id);
          this.deps.onChange();
        }
      });
      return this.store.get(id);
    }
    const task = this.store.get(id);
    if (task.status === "done" || task.status === "cancelled") throw new StoreError(`task ${id} is ${task.status}`);
    assertFree(this.store, task);
    assertModel(opts.model);
    this.store.enqueue(actor, id, false, opts);
    this.schedule();
    return this.store.get(id);
  }

  cancelQueued(actor: string, id: string): Task {
    if (!this.isQueued(id)) throw new StoreError(`task ${id} is not queued`);
    const task = this.store.dequeue(actor, id);
    this.deps.onChange();
    return task;
  }
}
