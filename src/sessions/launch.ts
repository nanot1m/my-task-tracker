import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, mkdirSync, openSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import { Store, StoreError, type Agent, type Session, type Task } from "../store.js";
import { mcpCommand } from "../config.js";
import { missingToolMessage } from "../tools.js";
import { loggedOutcome, sessionLogPath, startupError } from "../log.js";
import { releaseWorktree } from "./cleanup.js";
import { assertLaunchable, assertModel } from "./guards.js";
import { AGENT_NAMES, conflictInstructions, initialPrompt, resolvePrompt, resumePrompt, taskPrompt } from "./prompts.js";
import { installDeps, retryGuidance, signalGroup, type InstallHandle } from "./install.js";
import { orphanMessage, prepareWorktree, reconcileOrphans } from "./worktree.js";
import { writeSessionSettings } from "./permissions.js";
import { allSkills, enabledSkillsFor } from "../skills/registry.js";
import { installSkills } from "../skills/install.js";
import type { DepsStatus } from "./deps.js";
import type { CapCheck, FollowUp, Launched, LaunchOptions, Launcher, SessionConfig, StepOptions } from "./types.js";
import type { WorkflowRunner } from "../workflow/runner.js";

export interface LaunchHooks {
  // Called after a session's process has exited and its worktree was released.
  onExit(taskId: string): void;
  onChange(): void;
}

interface SpawnRequest {
  cwd: string; branch: string | null; resumed: boolean; deps: DepsStatus | null; agent: Agent; model?: string | null;
  parentSessionId: string | null; messages: FollowUp[] | null; previous?: Session | null; onResolved?: () => void; lost?: Session | null; step?: StepOptions;
}

const resumeNote = (lost: Session) => `resumed ${AGENT_NAMES[lost.agent]} as session ${lost.id} after a server restart`;

const EARLY_EXIT_MS = 15_000;
export const RESTART_MESSAGE = "The task tracker server restarted and your previous session ended with it. You are continuing after restart in the same worktree and branch: check the current state of your work (git status, git log, your task's events) and carry on from where you left off.";

const toml = (o: Record<string, string>) => `{${Object.entries(o).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(",")}}`;

export const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// The agent owns its process group, so its MCP servers and shells go with it.
const logLine = (id: string, text: string) => appendFileSync(sessionLogPath(id), JSON.stringify({ type: "stderr", text }) + "\n");

export class ProcessLauncher implements Launcher {
  private procs = new Map<string, ChildProcess>();
  private installs = new Map<string, InstallHandle>();
  private adopted = new Set<string>();
  private stopping = new Set<string>();
  readonly cfg: SessionConfig;
  runner: WorkflowRunner | null = null;

  constructor(private store: Store, cfg: SessionConfig, private caps: CapCheck, private hooks: LaunchHooks) {
    mkdirSync(dirname(sessionLogPath("x")), { recursive: true });
    mkdirSync(cfg.worktreeDir, { recursive: true });
    this.cfg = { ...cfg, worktreeDir: realpathSync(cfg.worktreeDir) };
    reconcileOrphans(store, this.cfg.worktreeDir);
    const lost: Session[] = [];
    for (const s of store.activeSessions()) {
      if (s.pid && alive(s.pid)) this.adopted.add(s.id);
      else lost.push(s);
    }
    for (const s of lost) this.recover(s);
    if (this.adopted.size) setInterval(() => this.pollAdopted(), 2000).unref();
  }

  // A session whose process died with the previous server is resumed once; a second loss releases the task instead.
  private recover(s: Session) {
    const outcome = loggedOutcome(s.id);
    if (outcome) return this.store.setSessionStatus(s.id, "exited", outcome === "completed" ? 0 : null, outcome);
    const task = this.store.get(s.task_id);
    const resumable = task.assignee === s.actor && task.status === "in_progress" && !this.store.events(s.task_id).some(e => e.body === resumeNote(s));
    this.store.setSessionStatus(s.id, "exited", null, "lost");
    if (!resumable) return this.markLost(s);
    try {
      this.resume(task, [{ text: RESTART_MESSAGE, human: false }], s);
    } catch (e) {
      this.markLost(s, `agent session was lost while the server was down and could not be resumed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private pollAdopted() {
    for (const id of this.adopted) {
      const s = this.store.getSession(id);
      if (s.status !== "exited" && s.pid && alive(s.pid)) continue;
      this.adopted.delete(id);
      if (s.status !== "exited") {
        const outcome = loggedOutcome(id);
        if (this.stopping.delete(id)) {
          this.store.setSessionStatus(id, "exited", null, "stopped");
          const t = this.store.get(s.task_id);
          if (t.assignee === s.actor && t.status === "in_progress") this.store.update("system", s.task_id, "agent session ended while the server was restarting");
        } else if (outcome) this.store.setSessionStatus(id, "exited", outcome === "completed" ? 0 : null, outcome);
        else this.markLost(s, "agent session ended without a result while detached from the server");
        releaseWorktree(this.store, this.cfg.worktreeDir, s);
        this.hooks.onExit(s.task_id);
      }
    }
  }

  // A lost agent cannot come back, so its claim is released; Resume continues in its worktree.
  private markLost(s: Session, note = "agent session was lost while the server was down"): Session {
    const session = this.store.setSessionStatus(s.id, "exited", null, "lost");
    const t = this.store.get(s.task_id);
    if (t.assignee === s.actor && t.status !== "done" && t.status !== "cancelled") {
      this.store.unassign("system", s.task_id);
      this.store.update("system", s.task_id, note);
    }
    return session;
  }

  launch(taskId: string, opts: LaunchOptions = {}): Launched {
    const parentSessionId = opts.parent ?? null;
    const task = assertLaunchable(this.store, taskId, !!opts.onResolved);
    const chosen = this.store.agentModel(task);
    const agent: Agent = opts.agent ?? chosen.agent ?? "claude";
    const model = opts.model ?? (opts.agent ? undefined : chosen.model ?? undefined);
    assertModel(model);
    if (!opts.onResolved && !opts.step && this.runner) {
      const run = this.runner.start(taskId, { agent, model });
      if (run) return this.store.sessionsForTask(taskId).findLast((s) => s.actor === run.actor) ?? this.store.get(taskId);
    }
    this.caps.checkCaps(taskId, !!opts.onResolved);
    const url = opts.onResolved && this.store.pullRequest(taskId);
    if (opts.onResolved && (!url || !task.project_id || !this.store.board().find(t => t.id === taskId)?.artifacts.some(a => a.url === url && a.conflicts))) {
      throw new StoreError("expected a project task with a conflicting PR");
    }
    const { cwd, branch, resumed, deps } = this.checkout(task);
    if (url) {
      if (!branch) throw new StoreError("expected a git worktree");
      const previous = this.store.sessionsForTask(taskId).at(-1);
      const text = conflictInstructions(url, branch);
      return this.spawn(task, { cwd, branch, resumed, deps, agent, model, previous, parentSessionId, messages: [{ text, human: false }], onResolved: opts.onResolved });
    }
    return this.spawn(task, { cwd, agent, model: model ?? null, parentSessionId, messages: null, branch, resumed, deps, step: opts.step });
  }

  checkoutDir(task: Task): string { return this.checkout(task).cwd; }

  resume(task: Task, messages: FollowUp[], lost: Session | null = null): Session {
    this.caps.checkCaps(task.id, false);
    const last = this.store.sessionsForTask(task.id).at(-1) ?? null;
    const { cwd, branch, resumed, deps } = this.checkout(task);
    return this.spawn(task, { cwd, branch, resumed, deps, messages, agent: last?.agent ?? "claude", parentSessionId: null, previous: last, lost });
  }

  private checkout(task: Task) {
    const project = task.project_id ? this.store.getProject(task.project_id) : null;
    const checkout = prepareWorktree(task, project, this.cfg);
    if (checkout.orphan) this.store.update("system", task.id, orphanMessage(checkout.orphan));
    if (checkout.resumed && checkout.deps?.installed && checkout.deps.changes.length) {
      this.store.update("system", task.id, `dependencies in the worktree are stale (${checkout.deps.changes.join("; ")}); reinstall with ${checkout.deps.spec.manager} before running tests`);
    }
    return checkout;
  }

  private spawn(task: Task, o: SpawnRequest): Session {
    const previous = o.previous ?? null;
    const canResume = previous?.agent === "claude" && o.agent === "claude" && !!previous?.conversation_id;
    const conversationId = canResume ? previous!.conversation_id : o.agent === "claude" ? randomUUID() : null;
    const project = task.project_id ? this.store.getProject(task.project_id) : null;
    const model = o.model ?? (o.onResolved ? null : previous?.model) ?? (o.agent === "codex" ? project?.codex_model || this.cfg.codexModel || null : null);
    const actor = o.step?.actor ?? previous?.actor;
    const session = this.store.createSession(task.id, o.cwd, { parentId: o.parentSessionId, agent: o.agent, model, conversationId, resolving: !!o.onResolved, ...(actor ? { actor } : {}) });
    let text = o.step
      ? `${taskPrompt(task, session.actor, o.branch, o.resumed)}\n\n${o.step.prompt}`
      : o.messages === null
        ? initialPrompt(this.store, task, session.actor, o.branch, o.resumed)
        : o.onResolved
          ? resolvePrompt(task, session.actor, o.messages[0]!.text)
          : resumePrompt(task, session.actor, o.messages, !canResume);
    const skills = project && o.branch ? this.installSkills(task.id, project.id, o.cwd, o.agent, o.step?.skills ?? []) : null;
    if (skills && !canResume) text += `\n\n${skills}`;
    const env = { TT_ACTOR: session.actor, TT_DB: this.cfg.dbPath };
    const settings = o.agent === "claude" ? writeSessionSettings(session.id, { worktreeDir: this.cfg.worktreeDir, cwd: o.cwd, repo: project?.path ?? null }) : null;
    const [bin, args] = this.command(o.agent, text, env, conversationId, canResume, model, settings);
    const start = () => {
      const startedAt = Date.now();
      const logPath = sessionLogPath(session.id);
      const fd = openSync(logPath, "a");
      // Detached with its own process group and file-backed stdio, so a server restart neither signals nor starves it.
      const child = spawn(bin, args, { cwd: o.cwd, detached: true, stdio: ["ignore", fd, fd], env: { ...process.env, ...env } });
      closeSync(fd);
      child.unref();
      let done = false;
      const settle = (code: number | null) => {
        if (done) return;
        done = true;
        this.procs.delete(session.id);
        const t = this.store.get(task.id);
        const early = !!code && t.assignee !== session.actor && Date.now() - startedAt < EARLY_EXIT_MS;
        const reason = code === 0 ? "completed" : code === null ? (this.stopping.delete(session.id) ? "stopped" : "killed") : early ? "startup_failed" : "failed";
        this.store.setSessionStatus(session.id, "exited", code, reason);
        if (early) {
          const err = startupError(session.id);
          this.store.update("system", task.id, `${AGENT_NAMES[o.agent]} failed to start (exit ${code})${err ? `: ${err}` : ""}`);
        } else if (t.assignee === session.actor && t.status === "in_progress" && !o.step) {
          this.store.update("system", task.id, `agent session exited with code ${code ?? "?"} before finishing`);
        }
        if (o.onResolved) {
          this.store.recordConflict("system", task.id, `Conflict resolution session ${session.id} ${code === 0 ? "completed" : code === null ? "stopped" : "failed (exit " + code + ")"}. Rechecking PR status.`);
          o.onResolved();
        }
        releaseWorktree(this.store, this.cfg.worktreeDir, session);
        this.hooks.onExit(task.id);
      };
      child.on("error", (e) => {
        const code = (e as NodeJS.ErrnoException).code;
        logLine(session.id, code === "ENOENT" ? missingToolMessage(bin) : `spawn failed: ${e.message}`);
        if (!child.pid) settle(1);
      });
      child.on("exit", settle);
      if (child.pid) this.store.setSessionPid(session.id, child.pid, logPath);
      this.procs.set(session.id, child);
    };
    const by = o.parentSessionId ? ` from agent session ${o.parentSessionId}` : "";
    const what = o.messages === null ? `launched ${AGENT_NAMES[o.agent]} session ${session.id}${by}` : `resumed ${AGENT_NAMES[o.agent]} as session ${session.id} with a message`;
    this.store.update("system", task.id, o.lost ? resumeNote(this.store.getSession(session.id)) : `${what}${o.branch ? ` on branch ${o.branch}` : ""}${o.resumed && o.messages === null ? " (continuing earlier work)" : ""}`);
    if (o.deps?.changes.length) this.install(task.id, session, o.cwd, o.deps, start);
    else start();
    return this.store.getSession(session.id);
  }

  // A failed install must not block the launch; the card says which skills are missing.
  private installSkills(taskId: string, projectId: string, cwd: string, agent: Agent, extra: string[]): string | null {
    const skills = enabledSkillsFor(this.store, projectId);
    if (extra.length) {
      const known = allSkills(this.store, projectId);
      const missing = extra.filter((name) => !known.some((s) => s.name === name || s.id === name));
      if (missing.length) this.store.update("system", taskId, `workflow step asks for unknown skills: ${missing.join(", ")}`);
      for (const s of known) if ((extra.includes(s.name) || extra.includes(s.id)) && !skills.some((k) => k.name === s.name)) skills.push(s);
    }
    try {
      return installSkills(cwd, agent, skills);
    } catch (e) {
      this.store.update("system", taskId, `could not install skills ${skills.map((s) => s.name).join(", ")}: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }

  // The agent starts once its dependencies are in place; a failed install still starts it so it can repair the worktree.
  private install(taskId: string, session: Session, cwd: string, deps: DepsStatus, start: () => void) {
    const handle = installDeps(cwd, deps);
    this.installs.set(session.id, handle);
    const why = deps.installed ? deps.changes.join("; ") : "no dependencies installed in this worktree";
    this.store.update("system", taskId, `installing dependencies with ${deps.spec.manager} (${why})`);
    handle.done.then((r) => {
      if (!this.installs.delete(session.id)) return;
      if (r.ok) this.store.update("system", taskId, `dependencies installed with ${r.command} in ${r.seconds}s`);
      else this.store.update("system", taskId, `dependency install failed: ${r.command} ${r.detail}\nThe agent starts anyway; ${retryGuidance(cwd, r)}.`);
      start();
    });
  }

  private command(agent: Agent, task: string, env: Record<string, string>, conversationId: string | null, resume: boolean, model: string | null, settings: string | null): [string, string[]] {
    const mcp = mcpCommand();
    if (agent === "codex") {
      return [this.cfg.codexBin, [
        "exec", "--json", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox",
        "-c", `mcp_servers.tasks.command=${JSON.stringify(mcp.command)}`,
        "-c", `mcp_servers.tasks.args=${JSON.stringify(mcp.args)}`,
        "-c", `mcp_servers.tasks.env=${toml(env)}`,
        ...(model ? ["-m", model] : []),
        ...this.cfg.codexArgs,
        task,
      ]];
    }
    return [this.cfg.claudeBin, [
      "-p", task,
      ...(model ? ["--model", model] : []),
      "--output-format", "stream-json", "--verbose",
      "--mcp-config", JSON.stringify({ mcpServers: { tasks: { ...mcp, env: { ...mcp.env, ...env } } } }), "--strict-mcp-config",
      "--permission-mode", "auto",
      ...(settings ? ["--settings", settings] : []),
      ...(conversationId ? [resume ? "--resume" : "--session-id", conversationId] : []),
      ...this.cfg.extraArgs,
    ]];
  }

  signal(id: string, action: "pause" | "resume" | "stop"): Session {
    const s = this.store.getSession(id);
    if (s.status === "exited") throw new StoreError(`session ${id} already exited`);
    const install = this.installs.get(id);
    if (install) {
      if (action !== "stop") throw new StoreError(`session ${id} is still installing dependencies`);
      this.installs.delete(id);
      install.abort();
      const session = this.store.setSessionStatus(id, "exited", null, "stopped");
      this.store.update("system", s.task_id, "stopped while installing dependencies");
      releaseWorktree(this.store, this.cfg.worktreeDir, session);
      this.hooks.onExit(s.task_id);
      return session;
    }
    const sig = action === "pause" ? "SIGSTOP" : action === "resume" ? "SIGCONT" : "SIGTERM";
    if (action === "stop") this.stopping.add(id);
    if (!s.pid || !alive(s.pid)) { this.stopping.delete(id); return this.markLost(s); }
    signalGroup(s.pid, sig);
    if (action === "stop") {
      const pid = s.pid;
      setTimeout(() => { if (this.procs.has(id) || this.adopted.has(id)) signalGroup(pid, "SIGKILL"); }, 5000).unref();
      return s;
    }
    return this.store.setSessionStatus(id, action === "pause" ? "paused" : "running");
  }

  stopAll(): number {
    const active = this.store.activeSessions();
    for (const s of active) this.signal(s.id, "stop");
    return active.length;
  }
}
