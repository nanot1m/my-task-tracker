import { spawn } from "node:child_process";
import { signalGroup } from "../sessions/install.js";

export interface CommandRun { done: Promise<{ code: number | null; output: string }>; abort(): void }
export type CommandRunner = (cwd: string, command: string, timeoutMs: number) => CommandRun;

const TAIL = 4000;

// Runs a node's command in the task worktree; only the output tail is kept since it ends up in the step detail.
export const runCommand: CommandRunner = (cwd, command, timeoutMs) => {
  const child = spawn("sh", ["-c", command], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env: process.env });
  let output = "";
  const collect = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-TAIL); };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  let timedOut = false;
  const kill = () => { if (child.pid) signalGroup(child.pid, "SIGKILL"); };
  const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
  timer.unref();
  const done = new Promise<{ code: number | null; output: string }>((resolve) => {
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: 127, output: `${output}\n${e.message}`.trim() }); });
    child.on("exit", (code) => { clearTimeout(timer); resolve({ code, output: timedOut ? `${output}\ncommand timed out after ${Math.round(timeoutMs / 60_000)} minutes`.trim() : output.trim() }); });
  });
  return { done, abort: kill };
};
