import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import type { MainUpdater } from "./autoupdate.js";
import type { Store } from "./store.js";

export const RESTART_ACTION = "server-restart";
const UPDATE_WINDOW_MS = 5 * 60_000;

const same = (a: string, b: string) => { try { return realpathSync(a) === realpathSync(b); } catch { return a === b; } };

// Explains why the server is going down. Agent sessions are detached and carry on; the next server reattaches to them.
export const restartReason = (store: Store, updater: MainUpdater, signal: string, workdir: string): { reason: string; projects: string[] } => {
  const file = process.env.TT_RESTART_REASON_FILE;
  let supervisor: string | null = null;
  if (file && existsSync(file)) {
    supervisor = readFileSync(file, "utf8").trim() || null;
    rmSync(file, { force: true });
  }
  const updated = updater.recentlyUpdated(UPDATE_WINDOW_MS);
  const own = store.projects().filter((p) => same(p.path, workdir)).map((p) => p.id);
  const parts = [supervisor ?? `received ${signal}`];
  const trigger = updated.filter((id) => own.includes(id));
  if (trigger.length) parts.push(`after the post-merge auto-update of ${trigger.map((id) => store.getProject(id).name).join(", ")} changed the server's own sources`);
  return { reason: parts.join(" "), projects: own.length ? own : store.projects().map((p) => p.id) };
};

export const shutdown = (store: Store, updater: MainUpdater, signal: string, workdir: string) => {
  const live = store.activeSessions();
  const { reason, projects } = restartReason(store, updater, signal, workdir);
  const body = `${reason}; ${live.length} agent session${live.length === 1 ? "" : "s"} left running detached${live.length ? `: ${live.map((s) => s.id).join(", ")}` : ""}`;
  for (const id of projects) store.logGitAction(id, "system", RESTART_ACTION, body, true);
  console.log(`server: shutting down (${body})`);
  store.close();
  process.exit(0);
};
