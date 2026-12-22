import { randomUUID } from "node:crypto";
import { Store, StoreError, type Limits, type Session, type Task } from "../store.js";
import { readSessionLog, sessionLogPath, type LogLine } from "../log.js";
import { AutoResolver } from "../watchers/autoresolve.js";
import { ProcessLauncher } from "./launch.js";
import { LaunchQueue } from "./queue.js";
import { Scheduler, type QueuedLaunch } from "./scheduler.js";
import { agentGraph, conversation, type AgentGraphView, type ConversationItem } from "./views.js";
import type { FollowUp, Launched, LaunchOptions, SessionConfig } from "./types.js";
import { WorkflowRunner, type StepAction } from "../workflow/runner.js";
import { runCommand } from "../workflow/command.js";
import { HookRunner, defaultShell, type HookDeps } from "../hooks/runner.js";
import { commentOnIssue } from "../issues.js";

export { AGENT_NAMES } from "./prompts.js";
export type { SessionConfig, LaunchOptions, Launched } from "./types.js";
export { isSession } from "./types.js";
export type { QueuedLaunch } from "./scheduler.js";
export type { AgentNode, AgentGraphView, ConversationItem } from "./views.js";

export class SessionManager {
  readonly onChange: () => void;
  private queue: LaunchQueue;
  private launcher: ProcessLauncher;
  private scheduler: Scheduler;
  private resolver: AutoResolver;
  private runner: WorkflowRunner;
  readonly hooks: HookRunner;
  // The server swaps these for versions that echo into the project chat and refresh its git view.
  hookEnv: Pick<HookDeps, "runShell" | "postChat" | "commentJira">;
  onPrCheck: (taskId: string) => void = () => {};
  private reasons: string[] = [];
  private scheduled = false;
  private stopping = false;

  constructor(private store: Store, cfg: SessionConfig, onChange: () => void) {
    this.onChange = onChange;
    this.queue = new LaunchQueue(store, () => ({ max_sessions: cfg.maxSessions, max_per_goal: cfg.maxPerGoal, max_resolvers: cfg.maxResolvers ?? 1 }));
    this.launcher = new ProcessLauncher(store, cfg, this.queue, {
      onChange,
      onExit: (taskId) => { onChange(); this.runner.tick(); this.flushPending(taskId); this.requestSchedule(`session of ${taskId} exited`); },
    });
    this.hookEnv = { runShell: defaultShell(store, cfg.worktreeDir), postChat: () => { throw new StoreError("chat is not available"); }, commentJira: () => { throw new StoreError("Jira is not available"); } };
    this.hooks = new HookRunner(store, {
      moveTask: (id, status, why) => { store.setStatus("system", id, status, `hook: ${why}`); },
      messageAgent: (id, message) => { this.message(id, message, "system"); },
      launchTask: (id, opts) => { this.run("system", id, opts); },
      runShell: (task, input) => this.hookEnv.runShell(task, input),
      postChat: (task, text) => this.hookEnv.postChat(task, text),
      commentIssue: (task, text) => {
        if (!task.project_id) throw new StoreError(`task ${task.id} has no project checkout`);
        return commentOnIssue(store.getProject(task.project_id).path, task.source_url!, text);
      },
      commentJira: (task, text, transition) => this.hookEnv.commentJira(task, text, transition),
      fetch: (...args) => fetch(...args),
    });
    this.runner = new WorkflowRunner(store, {
      launchStep: (task, step) => this.launcher.launch(task.id, { agent: step.agent, model: step.model, step: { prompt: step.prompt, actor: step.actor, skills: step.skills } }) as Session,
      stopSession: (id) => { try { this.launcher.signal(id, "stop"); } catch { /* already gone */ } },
      checkout: (task) => this.launcher.checkoutDir(task),
      runCommand,
      refreshPr: (taskId) => this.onPrCheck(taskId),
      fireHooks: (task, hooks, trigger, key) => { void this.hooks.fireOnce(task, hooks, trigger, key)?.then(onChange); },
      onChange,
    });
    this.launcher.runner = this.runner;
    this.resolver = new AutoResolver(store, this.launcher);
    this.scheduler = new Scheduler(store, {
      launcher: this.launcher,
      slots: this.queue,
      resolver: this.resolver,
      startWaitingChats: () => this.startWaitingChats(),
      onChange,
    });
  }

  set onConflictResolved(fn: (taskId: string) => void) { this.resolver.onResolved = fn; }
  get onConflictResolved() { return this.resolver.onResolved; }

  launch(taskId: string, opts: LaunchOptions = {}): Launched { return this.launcher.launch(taskId, opts); }
  run(actor: string, id: string, opts: LaunchOptions = {}): Launched | QueuedLaunch { return this.scheduler.run(actor, id, opts); }
  cancelQueued(actor: string, id: string): Task { return this.scheduler.cancelQueued(actor, id); }
  schedule(): Session[] {
    this.runner.tick();
    for (const run of this.hooks.tick()) void run.then(this.onChange);
    return this.scheduler.schedule();
  }

  // Every completion path funnels here; signals within one tick coalesce into a single scheduler run.
  requestSchedule(reason: string) {
    if (this.stopping) {
      if (!this.store.activeSessions().length) this.stopping = false;
      return;
    }
    this.reasons.push(reason);
    if (this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      const why = this.reasons.join("; ");
      this.reasons = [];
      this.scheduled = false;
      try { this.schedule(); } catch (e) { console.error(`scheduler run after ${why} failed`, e); }
    });
  }
  workflowStep(actor: string, taskId: string, action: StepAction) { return this.runner.control(actor, taskId, action); }
  waiting(): string[] { return this.scheduler.waiting(); }
  isQueued(id: string, order?: string[]): boolean { return this.scheduler.isQueued(id, order); }
  queuedState(id: string, active?: Session[], order?: string[]): string | null { return this.scheduler.queuedState(id, active, order); }
  pickupReason(task: Task, active?: Session[]): string | null { return this.scheduler.pickupReason(task, active); }

  limits(): Limits { return this.queue.limits(); }
  setLimits(patch: Partial<Record<keyof Limits, unknown>>): Limits {
    const limits = this.queue.setLimits(patch);
    this.schedule();
    this.onChange();
    return limits;
  }
  hasSlot(taskId: string, active?: Session[], chat?: boolean): boolean { return this.queue.hasSlot(taskId, active, chat); }
  slotReason(taskId: string, active?: Session[], chat?: boolean): string | null { return this.queue.slotReason(taskId, active, chat); }
  chatWaiting(): string[] { return this.queue.chatWaiting(); }
  pendingMessages(taskId: string): string[] { return this.queue.pendingMessages(taskId); }
  pendingQueue(taskId: string): { id: string; text: string }[] { return this.queue.pendingQueue(taskId); }

  // Also deletes the message event, so the conversation keeps no trace of the withdrawn message.
  removePending(taskId: string, id: string): void {
    const msg = this.queue.removePending(taskId, id);
    if (msg.eventId !== null) this.store.deleteMessage(taskId, msg.eventId);
    this.onChange();
  }

  signal(id: string, action: "pause" | "resume" | "stop"): Session { return this.launcher.signal(id, action); }
  // Stop-all means stop: the exits it causes must not start replacement work; later signals schedule again.
  stopAll(): number { this.stopping = true; return this.launcher.stopAll(); }

  message(taskId: string, text: string, from: string): { session: Session | null; queued: boolean } {
    const task = this.store.get(taskId);
    if (task.status === "done" || task.status === "cancelled") throw new StoreError(`task ${taskId} is ${task.status}; reopen it first`);
    const eventId = this.store.message(from, taskId, text);
    return this.deliver(taskId, text, from.startsWith("human:"), eventId);
  }

  // Hands text to the task's agent without logging it; the caller has already recorded the event.
  deliver(taskId: string, text: string, human = false, eventId: number | null = null): { session: Session | null; queued: boolean } {
    const task = this.store.get(taskId);
    const run = this.store.activeRun(taskId);
    // The runner reads human answers itself and starts the next step; waking the last step agent would run it twice.
    if (run && this.store.openStep(run.id)?.type === "ask_human" && eventId === null) return { session: null, queued: false };
    const last = this.store.sessionsForTask(taskId).at(-1);
    const live = !!last && last.status !== "exited";
    if (live || !this.queue.hasSlot(taskId, undefined, true)) {
      this.queue.addPending(taskId, { id: randomUUID(), eventId, text, human });
      if (!live) this.waitForSlot(taskId);
      this.onChange();
      return { session: live ? last : null, queued: true };
    }
    return { session: this.launcher.resume(task, [{ text, human }]), queued: false };
  }

  private waitForSlot(taskId: string) {
    if (this.queue.waitForSlot(taskId)) this.store.update("system", taskId, "Waiting for a slot, next in line");
  }

  private flushPending(taskId: string) {
    if (!this.queue.hasPending(taskId)) return;
    if (!this.queue.hasSlot(taskId, undefined, true)) return this.waitForSlot(taskId);
    const msgs: FollowUp[] = this.queue.takePending(taskId);
    try {
      this.launcher.resume(this.store.get(taskId), msgs);
    } catch (e) {
      this.store.update("system", taskId, `could not deliver message to agent: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // Queued chat messages take freed slots ahead of the scheduler; a task whose session is live again gets them on exit.
  private startWaitingChats(): number {
    let started = 0;
    for (const id of this.queue.chatWaiting()) {
      const active = this.store.activeSessions();
      if (active.some(s => s.task_id === id)) { this.queue.leaveChatQueue(id); continue; }
      if (!this.queue.hasSlot(id, active, true)) continue;
      this.flushPending(id);
      started++;
    }
    return started;
  }

  conversation(taskId: string, activity = false): ConversationItem[] {
    return conversation(this.store, taskId, activity, { messages: this.queue.pendingQueue(taskId), nextInLine: this.queue.isNextInLine(taskId) });
  }

  graph(): AgentGraphView { return agentGraph(this.store); }

  logPath(id: string) { return sessionLogPath(id); }

  log(id: string, after = 0): { lines: LogLine[]; next: number } {
    this.store.getSession(id);
    return readSessionLog(id, after);
  }
}
