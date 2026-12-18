import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { resolveTool } from "../tools.js";
import { writeInstalledFingerprint, type DepsStatus } from "./deps.js";

export interface InstallResult { ok: boolean; command: string; seconds: number; detail: string }

export interface InstallHandle { done: Promise<InstallResult>; abort(): void }

const INSTALL_TIMEOUT_MS = 15 * 60_000;
const DETAIL_LINES = 8;

const yarnBerry = (cwd: string, version: string | null) =>
  existsSync(join(cwd, ".yarnrc.yml")) || (!!version && Number(version.split(".")[0]) >= 2);

// Lockfiles are frozen so a worktree never rewrites what the branch committed; workspaces resolve from the root.
export const installCommand = (cwd: string, status: DepsStatus): [string, string[]] => {
  const { manager, version, lockfile } = status.spec;
  const viaCorepack = manager !== "npm" && !!version && !!resolveTool("corepack");
  const args: string[] = viaCorepack ? [manager] : [];
  if (manager === "npm") args.push(...(lockfile ? ["ci"] : ["install"]), "--no-audit", "--no-fund", "--prefer-offline");
  else if (manager === "pnpm") args.push("install", ...(lockfile ? ["--frozen-lockfile"] : []), "--prefer-offline");
  else if (yarnBerry(cwd, version)) args.push("install", ...(lockfile ? ["--immutable"] : []));
  else args.push("install", ...(lockfile ? ["--frozen-lockfile"] : []), "--non-interactive");
  return [viaCorepack ? "corepack" : manager, args];
};

// Package managers fork workers and scripts; signalling the group reaches them so pipes close promptly.
export const signalGroup = (pid: number, sig: NodeJS.Signals) => { try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch { /* already gone */ } } };

const tail = (buf: string) => buf.split("\n").map((l) => l.trimEnd()).filter(Boolean).slice(-DETAIL_LINES).join("\n");

const run = (cwd: string, bin: string, args: string[], onChild: (c: ChildProcess) => void): Promise<InstallResult> => new Promise((resolve) => {
  const command = [bin, ...args].join(" ");
  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 1000);
  let output = "";
  let timedOut = false;
  const child = spawn(bin, args, { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: process.env.CI ?? "1" } });
  onChild(child);
  const collect = (d: Buffer) => { output = (output + d.toString()).slice(-16_384); };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  const timer = setTimeout(() => { timedOut = true; if (child.pid) signalGroup(child.pid, "SIGKILL"); }, INSTALL_TIMEOUT_MS).unref();
  child.on("error", (e) => {
    clearTimeout(timer);
    const code = (e as NodeJS.ErrnoException).code;
    resolve({ ok: false, command, seconds: seconds(), detail: code === "ENOENT" ? `${bin} not found on PATH` : e.message });
  });
  child.on("close", (code, signal) => {
    clearTimeout(timer);
    if (code === 0) return resolve({ ok: true, command, seconds: seconds(), detail: "" });
    const why = timedOut ? `timed out after ${INSTALL_TIMEOUT_MS / 60_000} minutes` : code === null ? `was ${signal === "SIGTERM" ? "stopped" : "killed"}` : `exited with code ${code}`;
    resolve({ ok: false, command, seconds: seconds(), detail: [why, tail(output)].filter(Boolean).join("\n") });
  });
});

const active = new Map<string, Promise<unknown>>();

// Installs run one at a time per worktree; a second request waits for the first and then installs again.
export const installDeps = (cwd: string, status: DepsStatus): InstallHandle => {
  const [bin, args] = installCommand(cwd, status);
  let child: ChildProcess | null = null;
  let aborted = false;
  const previous = active.get(cwd) ?? Promise.resolve();
  const done = previous.catch(() => {}).then(async () => {
    if (aborted) return { ok: false, command: [bin, ...args].join(" "), seconds: 0, detail: "was stopped" };
    const result = await run(cwd, bin, args, (c) => { child = c; });
    if (result.ok) writeInstalledFingerprint(cwd, status.fingerprint);
    return result;
  });
  active.set(cwd, done);
  done.finally(() => { if (active.get(cwd) === done) active.delete(cwd); });
  return { done, abort: () => { aborted = true; if (child?.pid) signalGroup(child.pid, "SIGTERM"); } };
};

export const retryGuidance = (cwd: string, r: InstallResult) =>
  `fix the cause, then run \`${r.command}\` in ${cwd} or relaunch the task to retry`;
