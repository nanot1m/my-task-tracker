import { StoreError, type Agent, type Task } from "../store/types.js";
import type { Store } from "../store.js";
import { runShell, type ShellInput, type ShellResult } from "../shell.js";
import { describeHook, type HookTrigger, type TaskHook } from "../hooks.js";

const WEBHOOK_TIMEOUT_MS = 10_000;

export interface HookDeps {
  moveTask(id: string, status: "todo" | "in_progress", why: string): void;
  messageAgent(id: string, message: string): void;
  launchTask(id: string, opts: { agent?: Agent; model?: string }): void;
  runShell(task: Task, input: ShellInput): Promise<ShellResult>;
  postChat(task: Task, text: string): void;
  commentIssue(task: Task, text: string): Promise<void>;
  commentJira(task: Task, text: string, transition?: string): Promise<string>;
  fetch: typeof fetch;
}

export const defaultShell = (store: Store, worktreeDir: string) => async (task: Task, input: ShellInput): Promise<ShellResult> => {
  if (!task.project_id) throw new StoreError(`task ${task.id} has no project checkout`);
  return runShell(store.getProject(task.project_id).path, worktreeDir, input);
};

const tail = (s: string, n = 400) => s.trim().slice(-n);

// Runs a task's hooks once per completion signal. Every outcome is a "hook" event on the task; a failing hook never
// touches the task itself, so completion is never blocked by what happens afterwards.
export class HookRunner {
  constructor(private store: Store, private deps: HookDeps) {}

  // Claims every pending trigger synchronously so two ticks in the same window cannot both fire it.
  tick(): Promise<void>[] {
    const started: Promise<void>[] = [];
    for (const { task, trigger, key } of this.store.pendingHookTriggers()) {
      const run = this.fireOnce(task, task.hooks, trigger, key);
      if (run) started.push(run);
    }
    return started;
  }

  fireOnce(task: Task, hooks: TaskHook[], trigger: HookTrigger, key: string): Promise<void> | null {
    if (!hooks.some((h) => h.on === trigger) || !this.store.claimHookRun(key)) return null;
    return this.fire(task, hooks, trigger);
  }

  async fire(task: Task, hooks: TaskHook[], trigger: HookTrigger): Promise<void> {
    for (const hook of hooks) {
      if (hook.on !== trigger) continue;
      const label = `on ${trigger}: ${describeHook(hook)}`;
      try {
        const result = await this.execute(task, hook, trigger);
        this.store.logHook(task.id, `${label} · ${result}`);
      } catch (e) {
        this.store.logHook(task.id, `${label} · failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  private async execute(task: Task, hook: TaskHook, trigger: HookTrigger): Promise<string> {
    const a = hook.args ?? {};
    const target = hook.target ?? "";
    switch (hook.action) {
      case "move_task": {
        const status = a.status === "in_progress" ? "in_progress" : "todo";
        this.deps.moveTask(target, status, `#${task.id} ${trigger}`);
        return "moved";
      }
      case "message_agent": this.deps.messageAgent(target, a.message!); return "sent";
      case "launch_task": this.deps.launchTask(target, { agent: a.agent as Agent | undefined, model: a.model }); return "launched";
      case "run_shell": {
        const r = await this.deps.runShell(task, { command: a.command!, cwd: target || undefined, timeoutMs: a.timeout_seconds ? Number(a.timeout_seconds) * 1000 : undefined });
        const status = r.timedOut ? "timed out" : r.code === null ? `killed by ${r.signal}` : `exit ${r.code}`;
        const output = tail(r.stderr) || tail(r.stdout);
        if (r.code !== 0) throw new StoreError(`${status}${output ? `\n${output}` : ""}`);
        return `${status}${output ? `\n${output}` : ""}`;
      }
      case "post_chat": this.deps.postChat(task, a.message!); return "posted";
      case "comment_issue": {
        if (!task.source_url) throw new StoreError(`task ${task.id} has no source issue`);
        const pr = this.store.pullRequest(task.id);
        await this.deps.commentIssue(task, a.message ?? (pr ? `Done in ${pr}` : `Done: ${task.title}`));
        return `commented on ${task.source_url}`;
      }
      case "comment_jira": {
        const pr = this.store.pullRequest(task.id);
        return this.deps.commentJira(task, a.message ?? (pr ? `Done in ${pr}` : `Done: ${task.title}`), a.transition);
      }
      case "webhook": {
        const method = (a.method ?? "POST").toUpperCase();
        const body = method === "GET" || method === "HEAD" ? undefined : a.body ?? JSON.stringify({ task: { id: task.id, title: task.title, status: task.status, project_id: task.project_id }, trigger });
        const r = await this.deps.fetch(target, { method, headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS) });
        if (!r.ok) throw new StoreError(`HTTP ${r.status}`);
        return `HTTP ${r.status}`;
      }
    }
  }
}
