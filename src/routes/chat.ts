import type { Attachment } from "../chat.js";
import { json, readBody, sse, type Resource } from "./context.js";

export const chat: Resource = async ({ req, res, method, path, ctx }) => {
  const chm = /^\/api\/projects\/([^/]+)\/chat(?:\/(stream|queue|reset|planner)(?:\/([^/]+))?)?$/.exec(path);
  if (!chm) return false;
  const project = ctx.store.resolveProject(decodeURIComponent(chm[1] ?? ""));
  const room = ctx.chats.for(project.id);
  const sub = chm[2];
  if (sub === "planner" && method === "GET") return json(res, 200, room.selection());
  if (sub === "planner" && method === "PUT") {
    const { agent, model, access } = await readBody(req);
    return json(res, 200, room.select(agent, model, access));
  }
  if (sub === "stream" && method === "GET") return sse(req, res, ctx.chatPool(project.id), ": ok\n\n");
  if (!sub && method === "GET") return json(res, 200, room.history());
  if (!sub && method === "POST") {
    const body = await readBody(req, 30 << 20);
    const files = Array.isArray(body.files)
      ? (body.files as Attachment[]).filter((f) => f && typeof f.name === "string" && typeof f.data === "string").map((f) => ({ name: f.name, type: String(f.type ?? ""), data: f.data }))
      : [];
    return json(res, 202, room.send(typeof body.message === "string" ? body.message : "", files));
  }
  if (sub === "queue" && !chm[3] && method === "GET") return json(res, 200, room.queued());
  if (sub === "queue" && chm[3] && method === "DELETE") { room.remove(chm[3]); return json(res, 200, { ok: true }); }
  if (sub === "reset" && method === "POST") { room.reset(); return json(res, 200, { ok: true }); }
  return false;
};
