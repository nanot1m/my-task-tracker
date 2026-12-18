import { json, notFound, type Resource } from "./context.js";

export const sessions: Resource = async ({ res, method, path, url, ctx }) => {
  if (method === "POST" && path === "/api/sessions/stop-all") return json(res, 200, { stopped: ctx.sessions.stopAll() });
  const sm = /^\/api\/sessions\/([^/]+)\/(\w+)$/.exec(path);
  if (!sm) return false;
  const [, sid = "", action] = sm;
  if (method === "GET" && action === "log") return json(res, 200, ctx.sessions.log(sid, Number(url.searchParams.get("after") ?? 0)));
  if (method === "POST" && (action === "pause" || action === "resume" || action === "stop")) return json(res, 200, ctx.sessions.signal(sid, action));
  return notFound(res);
};
