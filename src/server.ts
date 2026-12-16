#!/usr/bin/env node
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { Store, StoreError, STATUSES, type Status } from "./store.js";
import { defaultActor, defaultDbPath } from "./config.js";

const PORT = Number(process.env.PORT ?? 4747);
const WEB_DIR = fileURLToPath(new URL("../web/dist/", import.meta.url));
const MIME: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".ico": "image/x-icon",
};

const store = new Store(defaultDbPath());
const actor = defaultActor();
const clients = new Set<ServerResponse>();

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const readBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
};

const broadcast = () => {
  const payload = `data: ${JSON.stringify(store.board())}\n\n`;
  for (const c of clients) c.write(payload);
};

let lastVersion = store.dataVersion();
setInterval(() => {
  const v = store.dataVersion();
  if (v !== lastVersion) { lastVersion = v; broadcast(); }
}, 500).unref();

const api = async (req: IncomingMessage, res: ServerResponse, path: string) => {
  if (req.method === "GET" && path === "/api/board") return json(res, 200, store.board());
  if (req.method === "GET" && path === "/api/stream") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write(`data: ${JSON.stringify(store.board())}\n\n`);
    clients.add(res);
    req.on("close", () => clients.delete(res));
    return;
  }
  const m = /^\/api\/tasks\/([^/]+)(?:\/(\w+))?$/.exec(path);
  if (!m) return json(res, 404, { error: "not found" });
  const [, id = "", action] = m;
  if (req.method === "GET" && !action) return json(res, 200, { ...store.get(id), events: store.events(id) });
  if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
  const body = await readBody(req);
  const message = typeof body.message === "string" ? body.message : undefined;
  switch (action) {
    case "status": {
      const status = body.status as Status;
      if (!STATUSES.includes(status)) throw new StoreError(`invalid status ${String(status)}`);
      return json(res, 200, store.setStatus(actor, id, status, message));
    }
    case "answer":
      if (!message) throw new StoreError("message is required");
      return json(res, 200, store.answer(actor, id, message));
    case "claim": return json(res, 200, store.claim(actor, id));
    case "release": return json(res, 200, store.release(actor, id));
    default: return json(res, 404, { error: "not found" });
  }
};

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
      if (req.method === "POST") broadcast();
    } else await serveStatic(res, path);
  } catch (e) {
    if (e instanceof StoreError) json(res, 400, { error: e.message });
    else { console.error(e); json(res, 500, { error: "internal error" }); }
  }
}).listen(PORT, () => console.log(`board: http://localhost:${PORT}`));

process.on("SIGINT", () => { store.close(); process.exit(0); });
