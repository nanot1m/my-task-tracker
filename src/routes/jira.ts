import { renderPage } from "../jira/page.js";
import { StoreError } from "../store.js";
import { json, notAllowed, readBody, type Resource } from "./context.js";

const html = (res: import("node:http").ServerResponse, body: string): true => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(body); return true; };

export const jira: Resource = async ({ req, res, method, path, url, ctx }) => {
  const { jira: connector, store } = ctx;
  if (path === "/api/jira/app") {
    if (method === "GET") return json(res, 200, await connector.app());
    if (method === "POST") return json(res, 200, await connector.setApp(await readBody(req)));
    return notAllowed(res);
  }
  if (path === "/api/jira/callback") return method === "GET" ? html(res, renderPage(await connector.handleCallback(url.searchParams), "/api/jira/select")) : notAllowed(res);
  if (path === "/api/jira/select") return method === "POST" ? html(res, renderPage(await connector.selectFromForm(req), "/api/jira/select")) : notAllowed(res);
  const m = /^\/api\/projects\/([^/]+)\/jira(?:\/(connect|disconnect|search|issues\/([^/]+)(?:\/(comments|transitions))?))?$/.exec(path);
  if (!m) return false;
  const project = store.resolveProject(decodeURIComponent(m[1]!));
  const action = m[2] ?? "";
  if (!action) return method === "GET" ? json(res, 200, await connector.status(project.id)) : notAllowed(res);
  if (action === "connect") {
    if (method !== "POST") return notAllowed(res);
    const body = await readBody(req);
    return json(res, 200, await connector.startConnect(project.id, typeof body.redirect_uri === "string" && body.redirect_uri ? body.redirect_uri : undefined));
  }
  if (action === "disconnect") { if (method !== "POST") return notAllowed(res); await connector.disconnect(project.id); return json(res, 200, await connector.status(project.id)); }
  const client = await connector.client(project.id);
  if (action === "search") {
    if (method !== "GET") return notAllowed(res);
    const jql = url.searchParams.get("jql");
    if (!jql) throw new StoreError("jql is required");
    return json(res, 200, await client.search(jql, { maxResults: Number(url.searchParams.get("limit") ?? 50) || 50, nextPageToken: url.searchParams.get("next") ?? undefined }));
  }
  const key = decodeURIComponent(m[3]!);
  const sub = m[4];
  if (!sub) return method === "GET" ? json(res, 200, await client.getIssue(key)) : notAllowed(res);
  if (sub === "comments") {
    if (method !== "POST") return notAllowed(res);
    const body = await readBody(req);
    if (typeof body.text !== "string" || !body.text.trim()) throw new StoreError("text is required");
    return json(res, 200, await client.addComment(key, body.text));
  }
  if (method === "GET") return json(res, 200, await client.transitions(key));
  if (method !== "POST") return notAllowed(res);
  const body = await readBody(req);
  if (typeof body.transition_id !== "string") throw new StoreError("transition_id is required");
  await client.transition(key, body.transition_id);
  return json(res, 200, { ok: true });
};
