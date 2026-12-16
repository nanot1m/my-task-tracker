import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, realpathSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { Store, StoreError, type Agent, type Session, type Task } from "./store.js";
import { mcpCommand } from "./config.js";
import { readSessionLog, sessionLogPath, type LogLine } from "./log.js";

export interface SessionConfig {
  worktreeDir: string;
  fallbackCwd: string;
  dbPath: string;
  maxSessions: number;
  maxPerGoal: number;
  claudeBin: string;
  extraArgs: string[];
  codexBin: string;
  codexArgs: string[];
}

const prompt = (task: Task, sessionId: string, branch: string | null, resumed: boolean) => `You are an agent working a task from the team task tracker. Your task id is ${task.id}, your actor id is agent:${sessionId}.

# Task
${task.title}

${task.description || "(no further description)"}

# Rules
- First call claim_task for ${task.id}. Call post_update after every meaningful step so humans can follow along.
${branch
  ? `- You are in a dedicated git worktree on branch ${branch}. Commit there. Never merge and never push to the default branch. If a remote exists, push the branch and open a PR with gh, then call add_artifact with the PR URL; otherwise call add_artifact with the branch name.${resumed ? `
- A previous session already worked on this branch. Run git log and git status first and continue from where it stopped.` : ""}
- node_modules is linked from the main checkout; do not run installs unless a dependency is genuinely missing.`
  : "- Work on a new git branch. Never merge, never push to the default branch. Open a PR or leave the branch and call add_artifact with its link."}
- If you discover follow-up work, create_task with parent_id ${task.id} and leave it unassigned.
- If you need a decision only a human can make, call ask_human and stop. Do not guess.
- When finished call set_status with status done and a one-line summary.`;

export const AGENT_NAMES: Record<Agent, string> = { claude: "Claude Code", codex: "Codex" };

const toml = (o: Record<string, string>) => `{${Object.entries(o).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(",")}}`;

export class SessionManager {
  private procs = new Map<string, ChildProcess>();
  readonly onChange: () => void;

  constructor(private store: Store, private cfg: SessionConfig, onChange: () => void) {
    this.onChange = onChange;
    mkdirSync(dirname(sessionLogPath("x")), { recursive: true });
    mkdirSync(cfg.worktreeDir, { recursive: true });
    this.cfg = { ...cfg, worktreeDir: realpathSync(cfg.worktreeDir) };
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
        this.releaseWorktree(s);
        this.onChange();
      }
    }
  }

  launch(taskId: string, opts: { parent?: string | null; agent?: Agent } = {}): Session {
    const parentSessionId = opts.parent ?? null;
    const agent: Agent = opts.agent ?? "claude";
    const task = this.store.get(taskId);
    if (task.status === "done" || task.status === "cancelled") throw new StoreError(`task ${taskId} is ${task.status}`);
    if (task.assignee && !task.assignee.startsWith("agent:")) throw new StoreError(`task ${taskId} is assigned to ${task.assignee}`);
    const project = task.project_id ? this.store.getProject(task.project_id) : null;
    const rawRepo = project?.path ?? this.cfg.fallbackCwd;
    if (!existsSync(rawRepo)) throw new StoreError(`project path ${rawRepo} does not exist`);
    const repo = realpathSync(rawRepo);
    const active = this.store.activeSessions();
    if (active.some((s) => s.task_id === taskId)) throw new StoreError(`task ${taskId} already has a running session`);
    if (active.length >= this.cfg.maxSessions) throw new StoreError(`max ${this.cfg.maxSessions} concurrent sessions reached`);
    const root = this.store.rootOf(taskId);
    const inGoal = active.filter((s) => this.store.rootOf(s.task_id) === root).length;
    if (inGoal >= this.cfg.maxPerGoal) throw new StoreError(`max ${this.cfg.maxPerGoal} sessions per goal reached`);

    const branch = isGitRepo(repo) ? `task/${task.id}` : null;
    let cwd = repo;
    let resumed = false;
    if (branch && project) {
      const existing = worktreeFor(repo, branch);
      if (existing && existsSync(existing)) {
        cwd = existing;
        resumed = true;
      } else {
        cwd = join(this.cfg.worktreeDir, `${project.name}-${task.id}`);
        if (existsSync(cwd) && readdirSync(cwd).length) throw new StoreError(`worktree directory ${cwd} already exists but is not registered with git; move or delete it and relaunch`);
        try {
          execFileSync("git", ["worktree", "prune"], { cwd: repo, stdio: "pipe" });
          execFileSync("git", ["worktree", "add", ...(branchExists(repo, branch) ? [] : ["-b", branch]), cwd, ...(branchExists(repo, branch) ? [branch] : [])], { cwd: repo, stdio: "pipe" });
          resumed = branchExists(repo, branch) && execFileSync("git", ["rev-list", "--count", `${defaultBranch(repo)}..${branch}`], { cwd: repo, stdio: "pipe" }).toString().trim() !== "0";
        } catch (e) {
          throw new StoreError(`could not create worktree: ${(e as { stderr?: Buffer }).stderr?.toString().trim() ?? String(e)}`);
        }
      }
      const mods = join(repo, "node_modules");
      if (existsSync(mods) && !existsSync(join(cwd, "node_modules"))) symlinkSync(mods, join(cwd, "node_modules"), "dir");
    }
    const sessionId = this.store.createSession(taskId, cwd, { parentId: parentSessionId, agent }).id;
    const session = this.store.getSession(sessionId);
    const env = { TT_ACTOR: `agent:${session.id}`, TT_DB: this.cfg.dbPath };
    const [bin, args] = this.command(agent, prompt(task, session.id, branch, resumed), env);
    const log = createWriteStream(this.logPath(session.id), { flags: "a" });
    const child = spawn(bin, args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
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
      this.releaseWorktree(session);
      this.onChange();
    });
    if (child.pid) this.store.setSessionPid(session.id, child.pid);
    this.procs.set(session.id, child);
    const by = parentSessionId ? ` from agent session ${parentSessionId}` : "";
    this.store.update("system", taskId, `launched ${AGENT_NAMES[agent]} session ${session.id}${by}${branch ? ` on branch ${branch}` : ""}${resumed ? " (continuing earlier work)" : ""}`);
    return this.store.getSession(session.id);
  }

  private command(agent: Agent, task: string, env: Record<string, string>): [string, string[]] {
    const mcp = mcpCommand();
    if (agent === "codex") {
      return [this.cfg.codexBin, [
        "exec", "--json", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox",
        "-c", `mcp_servers.tasks.command=${JSON.stringify(mcp.command)}`,
        "-c", `mcp_servers.tasks.args=${JSON.stringify(mcp.args)}`,
        "-c", `mcp_servers.tasks.env=${toml(env)}`,
        ...this.cfg.codexArgs,
        task,
      ]];
    }
    return [this.cfg.claudeBin, [
      "-p", task,
      "--output-format", "stream-json", "--verbose",
      "--mcp-config", JSON.stringify({ mcpServers: { tasks: { ...mcp, env } } }), "--strict-mcp-config",
      "--permission-mode", "auto",
      ...this.cfg.extraArgs,
    ]];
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

  // The branch keeps the work; a clean worktree is only a checkout and would block the next launch.
  private releaseWorktree(s: Session) {
    if (!s.cwd.startsWith(this.cfg.worktreeDir + "/") || !existsSync(s.cwd)) return;
    try {
      if (git(s.cwd, ["status", "--porcelain"]) !== "") return;
      execFileSync("git", ["worktree", "remove", "--force", s.cwd], { cwd: git(s.cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]), stdio: "pipe" });
    } catch (e) {
      this.store.update("system", s.task_id, `could not remove worktree ${s.cwd}: ${(e as { stderr?: Buffer }).stderr?.toString().trim() || String(e)}`);
    }
  }

  logPath(id: string) {
    return sessionLogPath(id);
  }

  log(id: string, after = 0): { lines: LogLine[]; next: number } {
    this.store.getSession(id);
    return readSessionLog(id, after);
  }
}

const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

const branchExists = (repo: string, branch: string) => {
  try { git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]); return true; } catch { return false; }
};

const defaultBranch = (repo: string) => {
  try { return git(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).replace(/^origin\//, ""); } catch { /* no remote */ }
  return branchExists(repo, "main") ? "main" : "master";
};

const worktreeFor = (repo: string, branch: string): string | null => {
  const out = git(repo, ["worktree", "list", "--porcelain"]);
  let path: string | null = null;
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice(9);
    else if (line === `branch refs/heads/${branch}` && path && path !== repo) return path;
  }
  return null;
};

const isGitRepo = (dir: string) => {
  try { execFileSync("git", ["rev-parse", "--git-dir"], { cwd: dir, stdio: "pipe" }); return true; } catch { return false; }
};

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
