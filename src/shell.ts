import { execFileSync, spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve, sep } from "node:path";
import { StoreError } from "./store.js";

export interface ShellResult { cwd: string; code: number | null; signal: string | null; timedOut: boolean; stdout: string; stderr: string }
export interface ShellInput { command: string; cwd?: string; timeoutMs?: number }

export const DEFAULT_TIMEOUT = 60_000;
export const MAX_TIMEOUT = 600_000;
const MAX_OUTPUT = 64 * 1024;

const within = (root: string, path: string) => path === root || path.startsWith(root + sep);

// Non-interactive children get only the server's PATH, which under the desktop app lacks Homebrew and nvm.
let cachedPath: string | undefined;
export const loginPath = (shell = process.env.SHELL || "/bin/sh"): string => {
  if (cachedPath === undefined) {
    try {
      cachedPath = execFileSync(shell, ["-lc", 'printf "%s" "$PATH"'], { stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).toString().trim() || (process.env.PATH ?? "");
    } catch { cachedPath = process.env.PATH ?? ""; }
  }
  return cachedPath;
};

export const resolveCwd = (projectPath: string, worktreeDir: string, cwd?: string): string => {
  const roots = [projectPath, worktreeDir].map((r) => { try { return realpathSync(r); } catch { return resolve(r); } });
  if (!cwd) return roots[0]!;
  const raw = isAbsolute(cwd) ? cwd : resolve(roots[0]!, cwd);
  let real: string;
  try { real = realpathSync(raw); } catch { throw new StoreError(`cwd ${cwd} does not exist`); }
  if (!roots.some((r) => within(r, real))) throw new StoreError(`cwd ${cwd} is outside the project and ${worktreeDir}`);
  return real;
};

const DESTRUCTIVE = /(?:^|[;&|(]\s*|\bsudo\s+)(?:rm\s+(?:-[a-zA-Z]*[rRf][a-zA-Z]*\s+|--recursive\s+|--force\s+|--no-preserve-root\s+)+|chmod\s+-R\s+|chown\s+-R\s+|mkfs\S*\s+|dd\s+.*of=|shred\s+|>\s*)(?<targets>[^;&|]*)/g;

const expand = (target: string) => {
  const t = target.replace(/^['"]|['"]$/g, "");
  if (t === "~" || t.startsWith("~/")) return homedir() + t.slice(1);
  if (t === "$HOME" || t.startsWith("$HOME/") || t.startsWith("${HOME}")) return homedir() + t.replace(/^\$\{?HOME\}?/, "");
  return t;
};

// Blocks only rm -rf and friends aimed outside the project and worktrees dir; everything inside is the planner's business.
export const destructiveTarget = (command: string, projectPath: string, worktreeDir: string): string | null => {
  const roots = [projectPath, worktreeDir].map((r) => { try { return realpathSync(r); } catch { return resolve(r); } });
  for (const m of command.matchAll(DESTRUCTIVE)) {
    for (const word of (m.groups?.targets ?? "").trim().split(/\s+/)) {
      if (!word || word.startsWith("-") || word.startsWith("/dev/null")) continue;
      const path = expand(word);
      if (!(isAbsolute(path) || path.startsWith("~") || path.startsWith("$HOME"))) continue;
      if (/[*?]/.test(path) && !roots.some((r) => within(r, resolve(path.split(/[*?]/)[0]!)))) return word;
      let real = resolve(path);
      try { real = realpathSync(real); } catch { /* unresolvable targets are judged by their literal path */ }
      if (!roots.some((r) => within(r, real))) return word;
    }
  }
  return null;
};

export const runShell = (projectPath: string, worktreeDir: string, input: ShellInput): Promise<ShellResult> => {
  const command = input.command.trim();
  if (!command) throw new StoreError("command is required");
  const cwd = resolveCwd(projectPath, worktreeDir, input.cwd);
  const blocked = destructiveTarget(command, projectPath, worktreeDir);
  if (blocked) throw new StoreError(`refused: destructive command targets ${blocked}, outside the project and ${worktreeDir}`);
  const timeoutMs = Math.min(Math.max(input.timeoutMs ?? DEFAULT_TIMEOUT, 1000), MAX_TIMEOUT);
  const shell = process.env.SHELL || "/bin/sh";
  return new Promise((done, fail) => {
    const child = spawn(shell, ["-c", command], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PATH: loginPath(shell), TT_SHELL: "1" } });
    let stdout = "", stderr = "", timedOut = false;
    const collect = (stream: NodeJS.ReadableStream, set: (s: string) => void, get: () => string) =>
      stream.on("data", (d: Buffer) => { if (get().length < MAX_OUTPUT) set((get() + d.toString()).slice(0, MAX_OUTPUT)); });
    collect(child.stdout, (s) => { stdout = s; }, () => stdout);
    collect(child.stderr, (s) => { stderr = s; }, () => stderr);
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid!, "SIGKILL"); } catch { child.kill("SIGKILL"); }
    }, timeoutMs);
    child.on("error", (e) => { clearTimeout(timer); fail(new StoreError(`could not start ${shell}: ${e.message}`)); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (timedOut) stderr += `${stderr.endsWith("\n") || !stderr ? "" : "\n"}[killed after ${timeoutMs} ms]`;
      done({ cwd, code, signal, timedOut, stdout, stderr });
    });
  });
};
