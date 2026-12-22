import type { IncomingMessage, ServerResponse } from "node:http";
import { Store, StoreError } from "../store.js";
import type { SessionManager } from "../sessions/index.js";
import type { ChatHub } from "../chat.js";
import type { GitCache } from "../gitcache.js";
import type { PrStatusPoller } from "../watchers/prstatus.js";
import type { MainUpdater } from "../autoupdate.js";
import type { JiraConnector } from "../jira/connector.js";

export interface AppContext {
  store: Store;
  sessions: SessionManager;
  chats: ChatHub;
  gitCache: GitCache;
  prStatus: PrStatusPoller;
  mainUpdater: MainUpdater;
  jira: JiraConnector;
  onMerged(taskId: string): void;
  actor: string;
  codexBin: string;
  worktreeDir: string;
  patchDir: string;
  board(): unknown[];
  boardClients: Set<ServerResponse>;
  agentClients: Set<ServerResponse>;
  canvasPool(projectId: string): Set<ServerResponse>;
  chatPool(projectId: string): Set<ServerResponse>;
}

export interface Request {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  path: string;
  url: URL;
  ctx: AppContext;
}

// Returns true when it answered the request, so the next resource is tried otherwise.
export type Resource = (r: Request) => Promise<boolean>;

export const json = (res: ServerResponse, status: number, body: unknown): true => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
  return true;
};

export const notAllowed = (res: ServerResponse) => json(res, 405, { error: "method not allowed" });
export const notFound = (res: ServerResponse) => json(res, 404, { error: "not found" });

export const readBody = async (req: IncomingMessage, limit = 1 << 20): Promise<Record<string, unknown>> => {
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

export const sse = (req: IncomingMessage, res: ServerResponse, pool: Set<ServerResponse>, first: string): true => {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  res.write(first);
  pool.add(res);
  req.on("close", () => pool.delete(res));
  return true;
};

export const push = (pool: Set<ServerResponse>, data: unknown) => {
  const payload = `data: ${JSON.stringify(data)}\n\n`;
  for (const c of pool) c.write(payload);
};
