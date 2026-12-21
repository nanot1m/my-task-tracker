import { gitInit, inspectPath, listFolders } from "../folders.js";
import { planSweep, runSweep } from "../sessions/cleanup.js";
import { StoreError } from "../store.js";
import { json, notAllowed, readBody, type Resource } from "./context.js";

const TOGGLES = ["auto-merge", "auto-resolve", "reserve-chat-slot", "auto-update-main"] as const;

export const projects: Resource = async ({ req, res, method, path, url, ctx }) => {
  const { store } = ctx;
  if (method === "GET" && path === "/api/projects") return json(res, 200, store.projects());
  if (method === "GET" && path === "/api/folders") {
    return json(res, 200, listFolders(url.searchParams.get("path") ?? undefined, { hidden: url.searchParams.get("hidden") === "1", query: url.searchParams.get("q") ?? undefined, projects: store.projects() }));
  }
  if (method === "GET" && path === "/api/projects/inspect") return json(res, 200, await inspectPath(url.searchParams.get("path") ?? "", store.projects()));
  if (method === "POST" && path === "/api/projects/init") return json(res, 200, await gitInit(String((await readBody(req)).path ?? ""), store.projects()));
  if (method === "POST" && path === "/api/projects") {
    const body = await readBody(req);
    return json(res, 200, store.addProject(String(body.name ?? ""), String(body.path ?? "")));
  }
  const m = /^\/api\/projects\/([^/]+)\/(auto-merge|auto-resolve|reserve-chat-slot|auto-update-main|update-command|codex-model|default-workflow|path|cleanup)$/.exec(path);
  if (!m) return false;
  const project = store.resolveProject(decodeURIComponent(m[1]!));
  const action = m[2]!;
  if (action === "cleanup") {
    if (method === "GET") return json(res, 200, planSweep(store, project));
    if (method !== "POST") return notAllowed(res);
    const result = runSweep(store, project, { patchDir: ctx.patchDir }, ctx.actor);
    ctx.gitCache.invalidate(project.path);
    return json(res, 200, result);
  }
  if (method !== "POST") return false;
  const body = await readBody(req);
  if (action === "path") {
    const info = await inspectPath(String(body.path ?? ""), store.projects().filter((p) => p.id !== project.id));
    if (info.error) throw new StoreError(info.error);
    ctx.gitCache.invalidate(project.path);
    return json(res, 200, store.setPath(project.id, info.path));
  }
  if (action === "update-command") return json(res, 200, store.setUpdateCommand(project.id, typeof body.command === "string" ? body.command : null));
  if (action === "default-workflow") {
    if (body.workflow_id !== null && typeof body.workflow_id !== "string") throw new StoreError("workflow_id must be a string or null");
    return json(res, 200, store.setDefaultWorkflow(project.id, body.workflow_id));
  }
  if (action === "codex-model") return json(res, 200, store.setCodexModel(project.id, typeof body.model === "string" ? body.model : null));
  const enabled = body.enabled === true;
  switch (action as typeof TOGGLES[number]) {
    case "auto-merge": return json(res, 200, store.setAutoMerge(project.id, enabled));
    case "auto-resolve": return json(res, 200, store.setAutoResolve(project.id, enabled));
    case "reserve-chat-slot": return json(res, 200, store.setReserveChatSlot(project.id, enabled));
    case "auto-update-main": return json(res, 200, store.setAutoUpdateMain(project.id, enabled));
  }
};
