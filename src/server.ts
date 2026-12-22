#!/usr/bin/env node
import { codexBinary } from "./codex.js";
import { createServer, type ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { Store, StoreError } from "./store.js";
import { SessionManager } from "./sessions/index.js";
import { ChatHub, type ChatEvent } from "./chat.js";
import { dataDir, defaultActor, defaultDbPath } from "./config.js";
import { GitCache } from "./gitcache.js";
import { startWatchers } from "./watchers/index.js";
import { handleApi } from "./routes/index.js";
import { json, push, type AppContext } from "./routes/context.js";
import { serveStatic } from "./routes/static.js";
import { fixPath } from "./tools.js";
import { shutdown } from "./shutdown.js";
import { runShell } from "./shell.js";
import { defaultSecrets } from "./secrets.js";
import { JiraConnector } from "./jira/connector.js";
import { commentOnJira } from "./jira-import.js";

fixPath();

const PORT = Number(process.env.PORT ?? 4747);
const DB_PATH = defaultDbPath();
const WORKDIR = process.env.TT_WORKDIR ?? process.cwd();
const WEB_ROOT = fileURLToPath(new URL("../web/", import.meta.url));
const WEB_DIR = join(WEB_ROOT, "dist");
const DEV = process.env.TT_DEV === "1";
const WORKTREE_DIR = join(homedir(), ".my-task-tracker", "worktrees");
const PATCH_DIR = join(dataDir(), "patches");
const ms = (name: string, fallback: number) => Number(process.env[name] ?? fallback);

const store = new Store(DB_PATH);
const actor = defaultActor();
const gitCache = new GitCache(ms("TT_GIT_CACHE_MS", 3000));
const codexBin = codexBinary();
const sessions = new SessionManager(store, {
  worktreeDir: WORKTREE_DIR,
  fallbackCwd: WORKDIR,
  dbPath: DB_PATH,
  maxSessions: ms("TT_MAX_SESSIONS", 3),
  maxPerGoal: ms("TT_MAX_PER_GOAL", 2),
  maxResolvers: ms("TT_MAX_RESOLVERS", 1),
  claudeBin: process.env.TT_CLAUDE_BIN ?? "claude",
  extraArgs: process.env.TT_CLAUDE_ARGS?.split(" ").filter(Boolean) ?? [],
  codexBin,
  codexArgs: process.env.TT_CODEX_ARGS?.split(" ").filter(Boolean) ?? [],
  codexModel: process.env.TT_CODEX_MODEL ?? null,
}, () => broadcast());
const chats = new ChatHub({
  dir: join(homedir(), ".my-task-tracker", "chat"),
  dbPath: DB_PATH,
  cwd: WORKDIR,
  serverUrl: `http://localhost:${PORT}`,
  claudeBin: process.env.TT_CLAUDE_BIN ?? "claude",
  actor: "agent:planner",
}, store);
const migrated = chats.migrateLegacy();
if (migrated) console.log(`chat: moved ${migrated.events} legacy messages to project ${store.getProject(migrated.projectId).name}`);

const pools = () => {
  const map = new Map<string, Set<ServerResponse>>();
  return (key: string) => { let s = map.get(key); if (!s) { s = new Set(); map.set(key, s); } return s; };
};
const boardClients = new Set<ServerResponse>();
const agentClients = new Set<ServerResponse>();
const canvasPool = pools();
const chatPool = pools();
chats.subscribe((projectId: string, e: ChatEvent) => push(chatPool(projectId), e));

const board = () => {
  const order = sessions.waiting();
  const chat = new Set(sessions.chatWaiting());
  const active = store.activeSessions();
  return store.board().map((t) => {
    const slot = sessions.queuedState(t.id, active, order);
    return { ...t, waiting: slot !== null, next_in_line: chat.has(t.id), slot, pickup: slot !== null || chat.has(t.id) ? null : sessions.pickupReason(t, active) };
  });
};
const broadcastAgents = () => { if (agentClients.size) push(agentClients, sessions.graph()); };
const broadcast = () => { push(boardClients, board()); broadcastAgents(); };
// Log activity does not change the database, so live sessions refresh on a timer.
setInterval(() => { if (store.activeSessions().length) broadcastAgents(); }, ms("TT_AGENT_REFRESH_MS", 5000)).unref();

const { autoMerger, cleaner, prStatus, mainUpdater, onMerged } = startWatchers(store, sessions, {
  patchDir: PATCH_DIR,
  prPollMs: ms("TT_PR_POLL_MS", 60_000),
  reviewPollMs: ms("TT_REVIEW_POLL_MS", 60_000),
  autoMergePollMs: ms("TT_AUTO_MERGE_POLL_MS", 60_000),
  cleanupMs: ms("TT_CLEANUP_MS", 24 * 60 * 60 * 1000),
}, broadcast, (projectId) => gitCache.invalidate(store.getProject(projectId).path));

// Agents write through the MCP process, so a data-version change is the only in-process signal of their completions.
let lastVersion = store.dataVersion();
setInterval(() => {
  const v = store.dataVersion();
  if (v !== lastVersion) { lastVersion = v; autoMerger.tick(); cleaner.tick(); broadcast(); sessions.requestSchedule("data changed"); }
}, 500).unref();
sessions.requestSchedule("server start");
setInterval(() => sessions.requestSchedule("periodic check"), ms("TT_SCHEDULE_MS", 30_000)).unref();

// Hooks run outside any request, so their shell commands and chat notes are surfaced the same way the planner's are.
const jira = new JiraConnector({ secrets: defaultSecrets(), store });
sessions.hookEnv = {
  commentJira: (task, text, transition) => commentOnJira(store, jira, task, text, transition),
  runShell: async (task, input) => {
    if (!task.project_id) throw new StoreError(`task ${task.id} has no project checkout`);
    const project = store.getProject(task.project_id);
    const r = await runShell(project.path, WORKTREE_DIR, input);
    store.logGitAction(project.id, "system", "shell", `hook of #${task.id}: ${input.command} (${r.timedOut ? "timed out" : `exit ${r.code ?? r.signal}`})`, r.code === 0);
    gitCache.invalidate(project.path);
    chats.for(project.id).echo({ type: "shell", command: input.command, cwd: r.cwd, code: r.code, timedOut: r.timedOut, stdout: r.stdout, stderr: r.stderr });
    return r;
  },
  postChat: (task, text) => {
    if (!task.project_id) throw new StoreError(`task ${task.id} has no project chat`);
    chats.for(task.project_id).post(`#${task.id} ${task.title}: ${text}`);
  },
};

const ctx: AppContext = { store, sessions, chats, gitCache, prStatus, mainUpdater, jira, onMerged, actor, codexBin, worktreeDir: WORKTREE_DIR, patchDir: PATCH_DIR, board, boardClients, agentClients, canvasPool, chatPool };

const vite = DEV
  ? await (await import("vite")).createServer({ root: WEB_ROOT, configFile: join(WEB_ROOT, "vite.config.ts"), server: { middlewareMode: true, hmr: { port: PORT + 1 } } })
  : null;

createServer(async (req, res) => {
  const path = new URL(req.url ?? "/", "http://x").pathname;
  try {
    if (path.startsWith("/api/")) {
      await handleApi(ctx, req, res, path);
      if (req.method === "POST" || req.method === "DELETE") { broadcast(); sessions.requestSchedule(`${req.method} ${path}`); }
    } else if (vite) vite.middlewares(req, res, () => { res.writeHead(404); res.end(); });
    else await serveStatic(WEB_DIR, res, path);
  } catch (e) {
    if (e instanceof StoreError) json(res, 400, { error: e.message });
    else { console.error(e); json(res, 500, { error: "internal error" }); }
  }
}).listen(PORT, () => console.log(`board: http://localhost:${PORT}${DEV ? " (dev, hot reload)" : ""}\nprojects: ${store.projects().map((p) => `${p.name} (${p.path})`).join(", ") || "none yet, add one with: tt project add <name> <path>"}`));

for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => shutdown(store, mainUpdater, sig, WORKDIR));
