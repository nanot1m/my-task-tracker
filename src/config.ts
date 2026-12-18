import { homedir, userInfo } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const dataDir = () => join(homedir(), ".my-task-tracker");
export const sessionsDir = () => join(dataDir(), "sessions");
export const defaultDbPath = () => process.env.TT_DB ?? join(dataDir(), "tasks.db");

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
