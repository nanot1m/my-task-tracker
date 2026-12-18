import { readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const dataDir = () => join(homedir(), ".my-task-tracker");
export const sessionsDir = () => join(dataDir(), "sessions");
export const defaultDbPath = () => process.env.TT_DB ?? desktopState()?.db ?? join(dataDir(), "tasks.db");

export const defaultActor = () => process.env.TT_ACTOR ?? `human:${userInfo().username}`;

export const mcpCommand = (): { command: string; args: string[]; env?: Record<string, string> } => {
  const here = fileURLToPath(import.meta.url);
  const dev = here.endsWith(".ts");
  const entry = join(dirname(here), dev ? "mcp.ts" : "mcp.js");
  if (process.versions.electron) return { command: process.execPath, args: [entry], env: { ELECTRON_RUN_AS_NODE: "1" } };
  if (!dev) return { command: process.execPath, args: [entry] };
  const loader = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
  return { command: process.execPath, args: ["--import", loader, entry] };
};

export interface DesktopState { pid: number; port: number; db: string }

export const desktopStateFile = () => process.env.TT_DESKTOP_STATE ?? join(dataDir(), "desktop.json");

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// The desktop app runs its own server on a random port; CLI and MCP follow it while it is running.
export const desktopState = (): DesktopState | null => {
  let raw: string;
  try { raw = readFileSync(desktopStateFile(), "utf8"); } catch { return null; }
  try {
    const s = JSON.parse(raw) as Partial<DesktopState>;
    if (typeof s.pid !== "number" || typeof s.port !== "number" || typeof s.db !== "string" || !alive(s.pid)) return null;
    return { pid: s.pid, port: s.port, db: s.db };
  } catch { return null; }
};

export const serverUrl = () => {
  if (process.env.TT_SERVER_URL) return process.env.TT_SERVER_URL;
  const desktop = desktopState();
  return desktop ? `http://127.0.0.1:${desktop.port}` : "http://localhost:4747";
};
