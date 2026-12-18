import { listCodexModels } from "../codex.js";
import { checkTools } from "../tools.js";
import { json, readBody, sse, type Resource } from "./context.js";

export const system: Resource = async ({ req, res, method, path, ctx }) => {
  const { sessions } = ctx;
  if (method === "GET" && path === "/api/board") return json(res, 200, ctx.board());
  if (method === "GET" && path === "/api/stream") return sse(req, res, ctx.boardClients, `data: ${JSON.stringify(ctx.board())}\n\n`);
  if (method === "GET" && path === "/api/settings") return json(res, 200, sessions.limits());
  if (method === "POST" && path === "/api/settings") {
    const body = await readBody(req);
    return json(res, 200, sessions.setLimits({ max_sessions: body.max_sessions, max_per_goal: body.max_per_goal, max_resolvers: body.max_resolvers }));
  }
  if (method === "GET" && path === "/api/tools") return json(res, 200, checkTools());
  if (method === "GET" && path === "/api/codex-models") return json(res, 200, await listCodexModels(ctx.codexBin));
  if (method === "GET" && path === "/api/agents/graph") return json(res, 200, sessions.graph());
  if (method === "GET" && path === "/api/agents/stream") return sse(req, res, ctx.agentClients, `data: ${JSON.stringify(sessions.graph())}\n\n`);
  return false;
};
