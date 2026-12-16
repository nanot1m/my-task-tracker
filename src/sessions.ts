import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Store, StoreError, type Session, type Task } from "./store.js";
import { mcpCommand } from "./config.js";

export interface SessionConfig {
  logDir: string;
  worktreeDir: string;
  fallbackCwd: string;
  dbPath: string;
  maxSessions: number;
  maxPerGoal: number;
  claudeBin: string;
  extraArgs: string[];
}

const prompt = (task: Task, sessionId: string, branch: string | null) => `You are an agent working a task from the team task tracker. Your task id is ${task.id}, your actor id is agent:${sessionId}.

# Task
${task.title}

${task.description || "(no further description)"}

# Rules
- First call claim_task for ${task.id}. Call post_update after every meaningful step so humans can follow along.
${branch
  ? `- You are in a dedicated git worktree on branch ${branch}. Commit there. Never merge and never push to the default branch. If a remote exists, push the branch and open a PR with gh, then call add_artifact with the PR URL; otherwise call add_artifact with the branch name.
- Dependencies may not be installed in this worktree; install them if you need them.`
  : "- Work on a new git branch. Never merge, never push to the default branch. Open a PR or leave the branch and call add_artifact with its link."}
- If you discover follow-up work, create_task with parent_id ${task.id} and leave it unassigned.
- If you need a decision only a human can make, call ask_human and stop. Do not guess.
- When finished call set_status with status done and a one-line summary.`;

export class SessionManager {
  private procs = new Map<string, ChildProcess>();
  readonly onChange: () => void;

  constructor(private store: Store, private cfg: SessionConfig, onChange: () => void) {
    this.onChange = onChange;
    mkdirSync(cfg.logDir, { recursive: true });
    for (const s of store.activeSessions()) {
      if (!s.pid || !alive(s.pid)) store.setSessionStatus(s.id, "exited", null);
      else this.adopted.add(s.id);
    }
    if (this.adopted.size) setInterval(() => this.pollAdopted(), 2000).unref();
  }

  private adopted = new Set<string>();

  private pollAdopted() {
    for (const id of this.adopted) {
      const s = this.store.getSession(id);
      if (s.status !== "exited" && s.pid && alive(s.pid)) continue;
      this.adopted.delete(id);
      if (s.status !== "exited") {
        this.store.setSessionStatus(id, "exited", null);
        const t = this.store.get(s.task_id);
        if (t.assignee === `agent:${id}` && t.status === "in_progress") this.store.update("system", s.task_id, "agent session ended while the server was restarting");
        this.onChange();
      }
    }
  }

  launch(taskId: string, parentSessionId: string | null = null): Session {
    const task = this.store.get(taskId);
    if (task.status === "done" || task.status === "cancelled") throw new StoreError(`task ${taskId} is ${task.status}`);
    if (task.assignee && !task.assignee.startsWith("agent:")) throw new StoreError(`task ${taskId} is assigned to ${task.assignee}`);
    const project = task.project_id ? this.store.getProject(task.project_id) : null;
    const repo = project?.path ?? this.cfg.fallbackCwd;
    if (!existsSync(repo)) throw new StoreError(`project path ${repo} does not exist`);
    const active = this.store.activeSessions();
    if (active.some((s) => s.task_id === taskId)) throw new StoreError(`task ${taskId} already has a running session`);
    if (active.length >= this.cfg.maxSessions) throw new StoreError(`max ${this.cfg.maxSessions} concurrent sessions reached`);
    const root = this.store.rootOf(taskId);
    const inGoal = active.filter((s) => this.store.rootOf(s.task_id) === root).length;
    if (inGoal >= this.cfg.maxPerGoal) throw new StoreError(`max ${this.cfg.maxPerGoal} sessions per goal reached`);

    const sessionId = this.store.createSession(taskId, repo, parentSessionId).id;
    const branch = isGitRepo(repo) ? `task/${task.id}` : null;
    let cwd = repo;
    if (branch && project) {
      cwd = join(this.cfg.worktreeDir, `${project.name}-${sessionId}`);
      try {
        execFileSync("git", ["worktree", "add", "-B", branch, cwd], { cwd: repo, stdio: "pipe" });
      } catch (e) {
        this.store.setSessionStatus(sessionId, "exited", null);
        throw new StoreError(`could not create worktree: ${(e as { stderr?: Buffer }).stderr?.toString().trim() ?? String(e)}`);
      }
      this.store.setSessionCwd(sessionId, cwd);
    }
    const session = this.store.getSession(sessionId);
    const mcp = JSON.stringify({ mcpServers: { tasks: { ...mcpCommand(), env: { TT_ACTOR: `agent:${session.id}`, TT_DB: this.cfg.dbPath } } } });
    const args = [
      "-p", prompt(task, session.id, branch),
      "--output-format", "stream-json", "--verbose",
      "--mcp-config", mcp, "--strict-mcp-config",
      "--permission-mode", "auto",
      ...this.cfg.extraArgs,
    ];
    const log = createWriteStream(this.logPath(session.id), { flags: "a" });
    const child = spawn(this.cfg.claudeBin, args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, TT_ACTOR: `agent:${session.id}`, TT_DB: this.cfg.dbPath } });
    child.stdout?.pipe(log, { end: false });
    child.stderr?.on("data", (d: Buffer) => log.write(JSON.stringify({ type: "stderr", text: d.toString() }) + "\n"));
    child.on("error", (e) => log.write(JSON.stringify({ type: "stderr", text: `spawn failed: ${e.message}` }) + "\n"));
    child.on("exit", (code) => {
      log.end();
      this.procs.delete(session.id);
      this.store.setSessionStatus(session.id, "exited", code);
      const t = this.store.get(taskId);
      if (t.assignee === `agent:${session.id}` && t.status === "in_progress") {
        this.store.update("system", taskId, `agent session exited with code ${code ?? "?"} before finishing`);
      }
      this.onChange();
    });
    if (child.pid) this.store.setSessionPid(session.id, child.pid);
    this.procs.set(session.id, child);
    const by = parentSessionId ? ` from agent session ${parentSessionId}` : "";
    this.store.update("system", taskId, branch ? `launched agent session ${session.id}${by} on branch ${branch}` : `launched agent session ${session.id}${by}`);
    return this.store.getSession(session.id);
  }

  signal(id: string, action: "pause" | "resume" | "stop"): Session {
    const s = this.store.getSession(id);
    if (s.status === "exited") throw new StoreError(`session ${id} already exited`);
    const proc = this.procs.get(id);
    const sig = action === "pause" ? "SIGSTOP" : action === "resume" ? "SIGCONT" : "SIGTERM";
    if (proc) proc.kill(sig);
    else if (s.pid && alive(s.pid)) process.kill(s.pid, sig);
    else return this.store.setSessionStatus(id, "exited", null);
    if (action === "stop") {
      setTimeout(() => { if (this.procs.has(id)) this.procs.get(id)?.kill("SIGKILL"); }, 5000).unref();
      return s;
    }
    return this.store.setSessionStatus(id, action === "pause" ? "paused" : "running");
  }

  stopAll(): number {
    const active = this.store.activeSessions();
    for (const s of active) this.signal(s.id, "stop");
    return active.length;
  }

  logPath(id: string) {
    return join(this.cfg.logDir, `${id}.jsonl`);
  }

  log(id: string, after = 0): { lines: LogLine[]; next: number } {
    this.store.getSession(id);
    const path = this.logPath(id);
    if (!existsSync(path)) return { lines: [], next: 0 };
    const raw = readFileSync(path, "utf8").split("\n").filter(Boolean);
    return { lines: raw.slice(after).map(parseLine).filter((l): l is LogLine => l !== null), next: raw.length };
  }
}

export interface LogLine { kind: "text" | "tool" | "result" | "stderr"; text: string }

const parseLine = (raw: string): LogLine | null => {
  let m: Record<string, unknown>;
  try { m = JSON.parse(raw); } catch { return { kind: "stderr", text: raw }; }
  if (m.type === "stderr") return { kind: "stderr", text: String(m.text).trim() };
  if (m.type === "result") return { kind: "result", text: `finished: ${String(m.subtype)}${m.total_cost_usd ? ` ($${Number(m.total_cost_usd).toFixed(2)})` : ""}` };
  if (m.type !== "assistant") return null;
  const content = (m.message as { content?: { type: string; text?: string; name?: string; input?: unknown }[] })?.content ?? [];
  const parts = content.map((c) => c.type === "text" ? { kind: "text" as const, text: c.text ?? "" } : c.type === "tool_use" ? { kind: "tool" as const, text: `${c.name} ${summarize(c.input)}` } : null);
  const first = parts.find((p) => p && p.text.trim());
  return first ?? null;
};

const summarize = (input: unknown) => {
  const s = JSON.stringify(input) ?? "";
  return s.length > 160 ? s.slice(0, 157) + "…" : s;
};

const isGitRepo = (dir: string) => {
  try { execFileSync("git", ["rev-parse", "--git-dir"], { cwd: dir, stdio: "pipe" }); return true; } catch { return false; }
};

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
