#!/usr/bin/env node
import { codexBinary, listCodexModels } from "./codex.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { Store, StoreError, STATUSES, AGENTS, type Agent, type Status } from "./store.js";
import { SessionManager } from "./sessions.js";
import { ChatHub, type Attachment, type ChatEvent } from "./chat.js";
import { dataDir, defaultActor, defaultDbPath } from "./config.js";
import { GIT_ACTIONS, LOG_PAGE, taskChanges, gitAction, type GitAction } from "./git.js";
import { GitCache } from "./gitcache.js";
import { checkReviews } from "./review.js";
import { AutoMerger, mergeTaskPr } from "./merge.js";
import { applyCanvasOps, summarizeCanvas, type CanvasOp } from "./canvas.js";
import { PrStatusPoller } from "./prstatus.js";
import { MainUpdater, UPDATE_ACTION } from "./autoupdate.js";
import { Cleaner, planSweep, runSweep } from "./cleanup.js";
import { deleteTask } from "./delete.js";
import { checkTools, fixPath } from "./tools.js";

fixPath();

const PORT = Number(process.env.PORT ?? 4747);
const DB_PATH = defaultDbPath();
const WORKDIR = process.env.TT_WORKDIR ?? process.cwd();
const WEB_ROOT = fileURLToPath(new URL("../web/", import.meta.url));
const WEB_DIR = join(WEB_ROOT, "dist");
const DEV = process.env.TT_DEV === "1";
const MIME: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".png": "image/png", ".webmanifest": "application/manifest+json",
};

const store = new Store(DB_PATH);
const actor = defaultActor();
const gitCache = new GitCache(Number(process.env.TT_GIT_CACHE_MS ?? 3000));
const clients = new Set<ServerResponse>();
const codexBin = codexBinary();
const WORKTREE_DIR = join(homedir(), ".my-task-tracker", "worktrees");
const sessions = new SessionManager(store, {
  worktreeDir: WORKTREE_DIR,
  fallbackCwd: WORKDIR,
  dbPath: DB_PATH,
  maxSessions: Number(process.env.TT_MAX_SESSIONS ?? 3),
  maxPerGoal: Number(process.env.TT_MAX_PER_GOAL ?? 2),
  maxResolvers: Number(process.env.TT_MAX_RESOLVERS ?? 1),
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
const canvasClients = new Map<string, Set<ServerResponse>>();
const canvasPool = (projectId: string) => { let s = canvasClients.get(projectId); if (!s) { s = new Set(); canvasClients.set(projectId, s); } return s; };
const chatClients = new Map<string, Set<ServerResponse>>();
const chatPool = (projectId: string) => { let s = chatClients.get(projectId); if (!s) { s = new Set(); chatClients.set(projectId, s); } return s; };
chats.subscribe((projectId: string, e: ChatEvent) => {
  const payload = `data: ${JSON.stringify(e)}\n\n`;
  for (const c of chatPool(projectId)) c.write(payload);
});

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const readBody = async (req: IncomingMessage, limit = 1 << 20): Promise<Record<string, unknown>> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new StoreError("request body too large");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
};

const agentClients = new Set<ServerResponse>();
const board = () => {
  const order = sessions.waiting();
  const waiting = new Set(order);
  const chat = new Set(sessions.chatWaiting());
  const active = store.activeSessions();
  return store.board().map((t) => {
    const slot = sessions.queuedState(t.id, active, order);
    return { ...t, waiting: slot !== null, next_in_line: chat.has(t.id), slot, pickup: slot !== null || chat.has(t.id) ? null : sessions.pickupReason(t, active) };
  });
};
const broadcast = () => {
  const payload = `data: ${JSON.stringify(board())}\n\n`;
  for (const c of clients) c.write(payload);
  broadcastAgents();
};
const broadcastAgents = () => {
  if (!agentClients.size) return;
  const graph = `data: ${JSON.stringify(sessions.graph())}\n\n`;
  for (const c of agentClients) c.write(graph);
};
// Log activity does not change the database, so live sessions refresh on a timer.
setInterval(() => { if (store.activeSessions().length) broadcastAgents(); }, Number(process.env.TT_AGENT_REFRESH_MS ?? 5000)).unref();

const sse = (req: IncomingMessage, res: ServerResponse, pool: Set<ServerResponse>, first: string) => {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  res.write(first);
  pool.add(res);
  req.on("close", () => pool.delete(res));
};

let lastVersion = store.dataVersion();
const prStatus = new PrStatusPoller(store, () => broadcast());
const mainUpdater = new MainUpdater(store, (projectId) => gitCache.invalidate(store.getProject(projectId).path));
const onMerged = (taskId: string) => void mainUpdater.afterMerge(taskId);
const autoMerger = new AutoMerger(store, (taskId) => { broadcast(); void prStatus.refreshTask(taskId); }, onMerged);
sessions.onConflictResolved = (taskId) => void prStatus.refreshTask(taskId);
setInterval(() => void prStatus.tick(), Number(process.env.TT_PR_POLL_MS ?? 60_000)).unref();
setTimeout(() => void prStatus.tick(), 2000).unref();
setInterval(() => checkReviews(store, broadcast, onMerged), Number(process.env.TT_REVIEW_POLL_MS ?? 60_000)).unref();
setInterval(() => autoMerger.poll(), Number(process.env.TT_AUTO_MERGE_POLL_MS ?? 60_000)).unref();
setTimeout(() => checkReviews(store, broadcast, onMerged), 3000).unref();
const cleaner = new Cleaner(store, { patchDir: join(dataDir(), "patches") }, broadcast);
setTimeout(() => cleaner.sweepAll(), 5000).unref();
setInterval(() => cleaner.sweepAll(), Number(process.env.TT_CLEANUP_MS ?? 24 * 60 * 60 * 1000)).unref();

setInterval(() => {
  sessions.schedule();
  const v = store.dataVersion();
  if (v !== lastVersion) { lastVersion = v; autoMerger.tick(); cleaner.tick(); broadcast(); }
}, 500).unref();

const api = async (req: IncomingMessage, res: ServerResponse, path: string) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (req.method === "GET" && path === "/api/board") return json(res, 200, board());
  if (req.method === "GET" && path === "/api/settings") return json(res, 200, sessions.limits());
  if (req.method === "POST" && path === "/api/settings") {
    const body = await readBody(req);
    return json(res, 200, sessions.setLimits({ max_sessions: body.max_sessions, max_per_goal: body.max_per_goal, max_resolvers: body.max_resolvers }));
  }
  if (req.method === "GET" && path === "/api/projects") return json(res, 200, store.projects());
  if (req.method === "POST" && path === "/api/projects") {
    const body = await readBody(req);
    return json(res, 200, store.addProject(String(body.name ?? ""), String(body.path ?? "")));
  }
  const am = /^\/api\/projects\/([^/]+)\/auto-merge$/.exec(path);
  if (req.method === "POST" && am) {
    const body = await readBody(req);
    return json(res, 200, store.setAutoMerge(store.resolveProject(decodeURIComponent(am[1]!)).id, body.enabled === true));
  }
  const ar = /^\/api\/projects\/([^/]+)\/auto-resolve$/.exec(path);
  if (req.method === "POST" && ar) {
    const body = await readBody(req);
    return json(res, 200, store.setAutoResolve(store.resolveProject(decodeURIComponent(ar[1]!)).id, body.enabled === true));
  }
  const rc = /^\/api\/projects\/([^/]+)\/reserve-chat-slot$/.exec(path);
  if (req.method === "POST" && rc) {
    const body = await readBody(req);
    return json(res, 200, store.setReserveChatSlot(store.resolveProject(decodeURIComponent(rc[1]!)).id, body.enabled === true));
  }
  const aum = /^\/api\/projects\/([^/]+)\/auto-update-main$/.exec(path);
  if (req.method === "POST" && aum) {
    const body = await readBody(req);
    return json(res, 200, store.setAutoUpdateMain(store.resolveProject(decodeURIComponent(aum[1]!)).id, body.enabled === true));
  }
  const ucm = /^\/api\/projects\/([^/]+)\/update-command$/.exec(path);
  if (req.method === "POST" && ucm) {
    const body = await readBody(req);
    return json(res, 200, store.setUpdateCommand(store.resolveProject(decodeURIComponent(ucm[1]!)).id, typeof body.command === "string" ? body.command : null));
  }
  if (req.method === "GET" && path === "/api/tools") return json(res, 200, checkTools());
  if (req.method === "GET" && path === "/api/codex-models") return json(res, 200, await listCodexModels(codexBin));
  const cmm = /^\/api\/projects\/([^/]+)\/codex-model$/.exec(path);
  if (req.method === "POST" && cmm) {
    const body = await readBody(req);
    return json(res, 200, store.setCodexModel(store.resolveProject(decodeURIComponent(cmm[1]!)).id, typeof body.model === "string" ? body.model : null));
  }
  const clm = /^\/api\/projects\/([^/]+)\/cleanup$/.exec(path);
  if (clm) {
    const project = store.resolveProject(decodeURIComponent(clm[1]!));
    if (req.method === "GET") return json(res, 200, planSweep(store, project));
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
    const result = runSweep(store, project, { patchDir: join(dataDir(), "patches") }, actor);
    gitCache.invalidate(project.path);
    return json(res, 200, result);
  }
  const gm = /^\/api\/projects\/([^/]+)\/git$/.exec(path);
  if (req.method === "GET" && gm) return json(res, 200, await gitCache.info(store.getProject(gm[1]!).path, url.searchParams.has("refresh")));
  const gam = /^\/api\/projects\/([^/]+)\/git\/([\w-]+)$/.exec(path);
  if (gam) {
    const project = store.getProject(gam[1]!);
    const action = gam[2]!;
    if (req.method === "GET" && action === "events") return json(res, 200, store.gitEvents(project.id));
    if (req.method === "GET" && action === "log") return json(res, 200, await gitCache.log(project.path, Number(url.searchParams.get("skip") ?? 0), Number(url.searchParams.get("limit") ?? LOG_PAGE)));
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (action === UPDATE_ACTION) {
      await mainUpdater.start(project.id, actor);
      const last = store.gitEvents(project.id, 1)[0];
      return json(res, 200, { output: last?.body ?? "", ok: last?.ok ?? true, info: await gitCache.info(project.path, true), events: store.gitEvents(project.id) });
    }
    if (!GIT_ACTIONS.includes(action as GitAction)) return json(res, 404, { error: "not found" });
    const body = await readBody(req);
    const input = { branch: typeof body.branch === "string" ? body.branch : undefined, path: typeof body.path === "string" ? body.path : undefined, message: typeof body.message === "string" ? body.message : undefined };
    const target = input.branch ?? input.path ?? "";
    try {
      const output = await gitAction(project.path, action as GitAction, input);
      store.logGitAction(project.id, actor, action, [target, output].filter(Boolean).join(": "), true);
      gitCache.invalidate(project.path);
      return json(res, 200, { output, info: await gitCache.info(project.path, true), events: store.gitEvents(project.id) });
    } catch (e) {
      if (e instanceof StoreError) store.logGitAction(project.id, actor, action, [target, e.message].filter(Boolean).join(": "), false);
      throw e;
    }
  }
  if (req.method === "POST" && path === "/api/tasks") {
    const body = await readBody(req);
    return json(res, 200, store.create(actor, {
      title: String(body.title ?? ""),
      description: typeof body.description === "string" ? body.description : undefined,
      project: typeof body.project === "string" ? body.project : undefined,
      depends_on: body.depends_on as string[] | undefined,
      parent_id: typeof body.parent_id === "string" ? body.parent_id : undefined,
      status: body.status === "todo" || body.status === "backlog" ? body.status : undefined,
      auto_merge: typeof body.auto_merge === "boolean" ? body.auto_merge : undefined,
    }));
  }
  const cm = /^\/api\/projects\/([^/]+)\/canvas(\/summary|\/stream)?$/.exec(path);
  if (cm) {
    const project = store.resolveProject(decodeURIComponent(cm[1] ?? ""));
    if (req.method === "GET" && cm[2] === "/summary") { const c = store.getCanvas(project.id); return json(res, 200, { project_id: c.project_id, updated_at: c.updated_at, summary: summarizeCanvas(c.document) }); }
    if (req.method === "GET" && cm[2] === "/stream") return sse(req, res, canvasPool(project.id), ": ok\n\n");
    if (cm[2]) return json(res, 405, { error: "method not allowed" });
    if (req.method === "GET") return json(res, 200, store.getCanvas(project.id));
    if (req.method === "PUT") return json(res, 200, store.putCanvas(project.id, await readBody(req, 30 << 20)));
    if (req.method === "PATCH") {
      const body = await readBody(req);
      if (!Array.isArray(body.ops) || body.ops.length === 0) throw new StoreError("ops must be a non-empty array");
      let result;
      try { result = applyCanvasOps(store.getCanvas(project.id).document, body.ops as CanvasOp[]); } catch (e) { throw new StoreError(e instanceof Error ? e.message : String(e)); }
      const canvas = store.putCanvas(project.id, result.document);
      const payload = `data: ${JSON.stringify(canvas)}\n\n`;
      for (const c of canvasPool(project.id)) c.write(payload);
      return json(res, 200, { project_id: canvas.project_id, updated_at: canvas.updated_at, created: result.created });
    }
    return json(res, 405, { error: "method not allowed" });
  }
  if (req.method === "GET" && path === "/api/stream") return sse(req, res, clients, `data: ${JSON.stringify(board())}\n\n`);
  if (req.method === "GET" && path === "/api/agents/graph") return json(res, 200, sessions.graph());
  if (req.method === "GET" && path === "/api/agents/stream") return sse(req, res, agentClients, `data: ${JSON.stringify(sessions.graph())}\n\n`);
  const chm = /^\/api\/projects\/([^/]+)\/chat(?:\/(stream|queue|reset|planner)(?:\/([^/]+))?)?$/.exec(path);
  if (chm) {
    const project = store.resolveProject(decodeURIComponent(chm[1] ?? ""));
    const chat = chats.for(project.id);
    const sub = chm[2];
    if (sub === "planner" && req.method === "GET") return json(res, 200, chat.selection());
    if (sub === "planner" && req.method === "PUT") {
      const { agent, model, access } = await readBody(req);
      return json(res, 200, chat.select(agent, model, access));
    }
    if (sub === "stream" && req.method === "GET") return sse(req, res, chatPool(project.id), ": ok\n\n");
    if (!sub && req.method === "GET") return json(res, 200, chat.history());
    if (!sub && req.method === "POST") {
      const body = await readBody(req, 30 << 20);
      const files = Array.isArray(body.files)
        ? (body.files as Attachment[]).filter((f) => f && typeof f.name === "string" && typeof f.data === "string").map((f) => ({ name: f.name, type: String(f.type ?? ""), data: f.data }))
        : [];
      return json(res, 202, chat.send(typeof body.message === "string" ? body.message : "", files));
    }
    if (sub === "queue" && !chm[3] && req.method === "GET") return json(res, 200, chat.queued());
    if (sub === "queue" && chm[3] && req.method === "DELETE") { chat.remove(chm[3]); return json(res, 200, { ok: true }); }
    if (sub === "reset" && req.method === "POST") { chat.reset(); return json(res, 200, { ok: true }); }
  }
  const pm = /^\/api\/polls\/([^/]+)\/(vote|close)$/.exec(path);
  if (pm && req.method === "POST") {
    const [, pid = "", action] = pm;
    const body = await readBody(req);
    const by = typeof body.actor === "string" && body.actor ? body.actor : actor;
    if (action === "vote") {
      const options = Array.isArray(body.options) ? body.options.map(Number) : [Number(body.option)];
      return json(res, 200, store.vote(by, pid, options));
    }
    const poll = store.closePoll(by, pid);
    const delivery = sessions.deliver(poll.task_id, `The team answered your poll "${poll.question}": ${poll.result}`);
    return json(res, 200, { poll, ...delivery });
  }
  if (req.method === "POST" && path === "/api/sessions/stop-all") return json(res, 200, { stopped: sessions.stopAll() });
  const sm = /^\/api\/sessions\/([^/]+)\/(\w+)$/.exec(path);
  if (sm) {
    const [, sid = "", action] = sm;
    if (req.method === "GET" && action === "log") {
      const after = Number(url.searchParams.get("after") ?? 0);
      return json(res, 200, sessions.log(sid, after));
    }
    if (req.method === "POST" && (action === "pause" || action === "resume" || action === "stop")) return json(res, 200, sessions.signal(sid, action));
    return json(res, 404, { error: "not found" });
  }
  const m = /^\/api\/tasks\/([^/]+)(?:\/(\w+))?$/.exec(path);
  if (!m) return json(res, 404, { error: "not found" });
  const [, id = "", action] = m;
  if (req.method === "GET" && !action) return json(res, 200, { ...store.get(id), events: store.events(id) });
  if (req.method === "GET" && action === "changes") {
    const task = store.get(id);
    return json(res, 200, task.project_id ? await taskChanges(store.getProject(task.project_id).path, task.id) : null);
  }
  if (req.method === "GET" && action === "activity") {
    return json(res, 200, {
      items: sessions.conversation(id, true),
      runs: store.sessionsForTask(id).map(({ id, agent, status, started_at }) => ({ id, agent, status, started_at })),
    });
  }
  if (req.method === "GET" && action === "conversation") return json(res, 200, sessions.conversation(id));
  if (req.method === "GET" && action === "polls") return json(res, 200, store.polls(id));
  if (req.method === "DELETE" && !action) return json(res, 200, deleteTask(store, actor, id, WORKTREE_DIR));
  if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
  const body = await readBody(req);
  const message = typeof body.message === "string" ? body.message : undefined;
  switch (action) {
    case "create": return json(res, 200, store.create(actor, { title: String(body.title ?? ""), parent_id: id, depends_on: body.depends_on as string[] | undefined, status: body.status === "todo" || body.status === "backlog" ? body.status : undefined }));
    case "status": {
      const status = body.status as Status;
      if (!STATUSES.includes(status)) throw new StoreError(`invalid status ${String(status)}`);
      return json(res, 200, store.setStatus(actor, id, status, message, undefined, body.cascade !== false));
    }
    case "move": {
      const status = body.status === undefined ? undefined : body.status as Status;
      if (status !== undefined && !STATUSES.includes(status)) throw new StoreError(`invalid status ${String(status)}`);
      const before = body.before === null ? null : typeof body.before === "string" ? body.before : undefined;
      return json(res, 200, store.move(actor, id, { status, before }, body.cascade !== false));
    }
    case "dependencies": return json(res, 200, store.setDependencies(actor, id, body.depends_on as string[]));
    case "auto-merge": {
      if (typeof body.enabled !== "boolean") throw new StoreError("enabled must be true or false");
      return json(res, 200, store.setTaskAutoMerge(actor, id, body.enabled));
    }
    case "answer":
      if (!message) throw new StoreError("message is required");
      return json(res, 200, store.answer(actor, id, message));
    case "poll": {
      const by = typeof body.actor === "string" && body.actor ? body.actor : actor;
      const options = Array.isArray(body.options) ? body.options.map(String) : [];
      return json(res, 200, store.createPoll(by, id, String(body.question ?? ""), options, body.multi === true));
    }
    case "resolve":
    case "launch": {
      const by = typeof body.actor === "string" && body.actor.startsWith("agent:") ? body.actor.slice("agent:".length) : null;
      const parent = by && store.findSession(by) ? by : null;
      const agent = (body.agent ?? "claude") as Agent;
      if (!AGENTS.includes(agent)) throw new StoreError(`invalid agent ${String(agent)}; expected ${AGENTS.join(" or ")}`);
      return json(res, 200, sessions.run(actor, id, { parent, agent, onResolved: action === "resolve" ? () => void prStatus.refreshTask(id) : undefined, model: body.model as string | undefined }));
    }
    case "cancel-queue": return json(res, 200, sessions.cancelQueued(actor, id));
    case "stop": {
      const s = store.activeSessions().find((x) => x.task_id === id);
      if (!s) throw new StoreError(`task ${id} has no running session`);
      return json(res, 200, sessions.signal(s.id, "stop"));
    }
    case "merge": { const task = await mergeTaskPr(store, actor, id, { onMerged }); void prStatus.refreshTask(id); return json(res, 200, task); }
    case "retry-resolve": { store.requestResolveRetry(actor, id); sessions.schedule(); return json(res, 200, store.board().find((t) => t.id === id) ?? store.get(id)); }
    case "pr-refresh": await prStatus.refreshTask(id); return json(res, 200, store.board().find((t) => t.id === id) ?? store.get(id));
    case "claim": return json(res, 200, store.claim(actor, id));
    case "release": return json(res, 200, store.release(actor, id));
    case "unassign": return json(res, 200, store.unassign(actor, id));
    case "message": {
      if (!message) throw new StoreError("message is required");
      const from = typeof body.actor === "string" && body.actor ? body.actor : actor;
      return json(res, 200, sessions.message(id, message, from));
    }
    default: return json(res, 404, { error: "not found" });
  }
};

const vite = DEV
  ? await (await import("vite")).createServer({ root: WEB_ROOT, configFile: join(WEB_ROOT, "vite.config.ts"), server: { middlewareMode: true, hmr: { port: PORT + 1 } } })
  : null;

const serveStatic = async (res: ServerResponse, path: string) => {
  const rel = normalize(path === "/" ? "/index.html" : path).replace(/^(\.\.[/\\])+/, "");
  let file = join(WEB_DIR, rel);
  try {
    if (!(await stat(file)).isFile()) throw new Error();
  } catch {
    file = join(WEB_DIR, "index.html");
  }
  try {
    const data = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end("web/dist not built. Run: npm run build:web");
  }
};

createServer(async (req, res) => {
  const path = new URL(req.url ?? "/", "http://x").pathname;
  try {
    if (path.startsWith("/api/")) {
      await api(req, res, path);
      if (req.method === "POST" || req.method === "DELETE") { sessions.schedule(); broadcast(); }
    } else if (vite) vite.middlewares(req, res, () => { res.writeHead(404); res.end(); });
    else await serveStatic(res, path);
  } catch (e) {
    if (e instanceof StoreError) json(res, 400, { error: e.message });
    else { console.error(e); json(res, 500, { error: "internal error" }); }
  }
}).listen(PORT, () => console.log(`board: http://localhost:${PORT}${DEV ? " (dev, hot reload)" : ""}\nprojects: ${store.projects().map((p) => `${p.name} (${p.path})`).join(", ") || "none yet, add one with: tt project add <name> <path>"}`));

process.on("SIGINT", () => { store.close(); process.exit(0); });
