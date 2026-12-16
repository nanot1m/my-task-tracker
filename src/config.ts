import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const defaultDbPath = () => process.env.TT_DB ?? join(homedir(), ".my-task-tracker", "tasks.db");

export const defaultActor = () => process.env.TT_ACTOR ?? `human:${userInfo().username}`;

export const mcpCommand = (): { command: string; args: string[] } => {
  const here = fileURLToPath(import.meta.url);
  const dev = here.endsWith(".ts");
  const entry = join(dirname(here), dev ? "mcp.ts" : "mcp.js");
  return { command: process.execPath, args: dev ? ["--import", "tsx", entry] : [entry] };
};
