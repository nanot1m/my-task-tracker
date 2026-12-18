import { Store, StoreError, type Limits, type Session } from "../store.js";
import type { CapCheck, FollowUp, PendingMessage, SlotPolicy } from "./types.js";

const resolvers = (active: Session[]) => active.filter((s) => s.resolving);
const workers = (active: Session[]) => active.filter((s) => !s.resolving);

// Conflict resolvers have their own pool: they never count against the normal caps and normal work never takes their slots.
export class LaunchQueue implements CapCheck, SlotPolicy {
  private pending = new Map<string, PendingMessage[]>();
  // Tasks whose queued messages have no running session and wait for a slot; they start before any scheduled work.
  private chatQueue: string[] = [];

  constructor(private store: Store, private defaults: () => Limits) {}

  limits(): Limits {
    return this.store.limits(this.defaults());
  }

  setLimits(patch: Partial<Record<keyof Limits, unknown>>): Limits {
    return this.store.setLimits(patch, this.defaults());
  }

  checkCaps(taskId: string, resolving: boolean) {
    const active = this.store.activeSessions();
    if (active.some((s) => s.task_id === taskId)) throw new StoreError(`task ${taskId} already has a running session`);
    const { max_sessions, max_per_goal, max_resolvers } = this.limits();
    if (resolving) {
      if (resolvers(active).length >= max_resolvers) throw new StoreError(`max ${max_resolvers} concurrent conflict resolvers reached`);
      return;
    }
    const normal = workers(active);
    if (normal.length >= max_sessions) throw new StoreError(`max ${max_sessions} concurrent sessions reached`);
    const root = this.store.rootOf(taskId);
    const inGoal = normal.filter((s) => this.store.rootOf(s.task_id) === root).length;
    if (inGoal >= max_per_goal) throw new StoreError(`max ${max_per_goal} sessions per goal reached`);
  }

  hasSlot(taskId: string, active = this.store.activeSessions(), chat = false): boolean {
    return this.slotReason(taskId, active, chat) === null;
  }

  // Why no session can start right now, naming the pool that is full; null when a slot is free.
  // In Review tasks only reach the scheduler for conflict resolution, so they are measured against the resolver pool.
  // Scheduled work leaves one slot free when any project reserves it for chat; chat ignores the reservation.
  slotReason(taskId: string, active = this.store.activeSessions(), chat = false): string | null {
    const { max_sessions, max_per_goal, max_resolvers } = this.limits();
    if (this.store.get(taskId).status === "in_review") {
      const busy = resolvers(active).length;
      return busy >= max_resolvers ? `waiting for a resolver slot, ${busy} of ${max_resolvers} resolving` : null;
    }
    const normal = workers(active);
    const reserved = !chat && this.store.projects().some(p => p.reserve_chat_slot) ? 1 : 0;
    if (normal.length >= max_sessions - reserved) return `waiting for a slot (${normal.length}/${max_sessions} running${reserved ? ", one reserved for chat" : ""})`;
    const root = this.store.rootOf(taskId);
    const inGoal = normal.filter((s) => this.store.rootOf(s.task_id) === root).length;
    return inGoal >= max_per_goal ? `waiting for a slot (${inGoal}/${max_per_goal} running under this parent task)` : null;
  }

  addPending(taskId: string, message: PendingMessage) {
    this.pending.set(taskId, [...(this.pending.get(taskId) ?? []), message]);
  }

  pendingMessages(taskId: string): string[] {
    return this.pending.get(taskId)?.map(m => m.text) ?? [];
  }

  pendingQueue(taskId: string): { id: string; text: string }[] {
    return this.pending.get(taskId)?.map(({ id, text }) => ({ id, text })) ?? [];
  }

  removePending(taskId: string, id: string): PendingMessage {
    const msgs = this.pending.get(taskId) ?? [];
    const msg = msgs.find(m => m.id === id);
    if (!msg) throw new StoreError(`no queued message ${id}`);
    const rest = msgs.filter(m => m !== msg);
    if (rest.length) this.pending.set(taskId, rest);
    else {
      this.pending.delete(taskId);
      this.leaveChatQueue(taskId);
    }
    return msg;
  }

  hasPending(taskId: string): boolean {
    return !!this.pending.get(taskId)?.length;
  }

  takePending(taskId: string): FollowUp[] {
    const msgs = this.pending.get(taskId) ?? [];
    this.pending.delete(taskId);
    this.leaveChatQueue(taskId);
    return msgs.map(({ text, human }) => ({ text, human }));
  }

  waitForSlot(taskId: string): boolean {
    if (this.chatQueue.includes(taskId)) return false;
    this.chatQueue.push(taskId);
    return true;
  }

  leaveChatQueue(taskId: string) {
    this.chatQueue = this.chatQueue.filter(id => id !== taskId);
  }

  chatWaiting(): string[] {
    return [...this.chatQueue];
  }

  isNextInLine(taskId: string): boolean {
    return this.chatQueue.includes(taskId);
  }
}
