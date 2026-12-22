import { gitInit, inspectPath, listFolders } from "../folders.js";
import { planSweep, runSweep } from "../sessions/cleanup.js";
import { StoreError } from "../store.js";
import { importFromGitHub, listIssues, type IssueState } from "../issues.js";
import { importFromJira, jiraStatus, listJiraIssues, type JiraFilters, type StatusCategory } from "../jira.js";
import { json, notAllowed, readBody, type Resource } from "./context.js";

const TOGGLES = ["auto-merge", "auto-resolve", "reserve-chat-slot", "auto-update-main"] as const;

export const projects: Resource = async ({ req, res, method, path, url, ctx }) => {
  const { store } = ctx;
  if (method === "GET" && path === "/api/projects") return json(res, 200, store.projects());
  if (path === "/api/jira/status") return method === "GET" ? json(res, 200, jiraStatus()) : notAllowed(res);
  if (method === "GET" && path === "/api/folders") {
    return json(res, 200, listFolders(url.searchParams.get("path") ?? undefined, { hidden: url.searchParams.get("hidden") === "1", query: url.searchParams.get("q") ?? undefined, projects: store.projects() }));
  }
  if (method === "GET" && path === "/api/projects/inspect") return json(res, 200, await inspectPath(url.searchParams.get("path") ?? "", store.projects()));
  if (method === "POST" && path === "/api/projects/init") return json(res, 200, await gitInit(String((await readBody(req)).path ?? ""), store.projects()));
  if (method === "POST" && path === "/api/projects") {
    const body = await readBody(req);
    return json(res, 200, store.addProject(String(body.name ?? ""), String(body.path ?? "")));
  }
  const m = /^\/api\/projects\/([^/]+)\/(auto-merge|auto-resolve|reserve-chat-slot|auto-update-main|update-command|codex-model|default-workflow|path|cleanup|issues|import-issues|jira-issues|import-jira)$/.exec(path);
  if (!m) return false;
  const project = store.resolveProject(decodeURIComponent(m[1]!));
  const action = m[2]!;
  if (action === "issues") {
    if (method !== "GET") return notAllowed(res);
    const state = url.searchParams.get("state");
    return json(res, 200, await listIssues(store, project, state === "closed" || state === "all" ? state : "open"));
  }
  if (action === "import-issues") {
    if (method !== "POST") return notAllowed(res);
    const body = await readBody(req);
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined);
    const result = await importFromGitHub(store, ctx.actor, project, {
      ids: Array.isArray(body.ids) ? body.ids.map(Number) : undefined,
      text: typeof body.text === "string" ? body.text : undefined,
      labels: strings(body.labels), assignee: typeof body.assignee === "string" ? body.assignee : undefined,
      milestone: typeof body.milestone === "string" ? body.milestone : undefined,
      state: body.state as IssueState | undefined,
      status: body.status === "todo" ? "todo" : "backlog", comment: body.comment === true,
    });
    ctx.sessions.requestSchedule(`imported ${result.created.length} issues`);
    return json(res, 200, result);
  }
  if (action === "jira-issues" || action === "import-jira") {
    if (method !== (action === "jira-issues" ? "GET" : "POST")) return notAllowed(res);
    const body = action === "jira-issues" ? Object.fromEntries(url.searchParams) as Record<string, unknown> : await readBody(req);
    const text = (k: string) => (typeof body[k] === "string" && (body[k] as string).trim() ? (body[k] as string).trim() : undefined);
    const list = (k: string) => (Array.isArray(body[k]) ? (body[k] as unknown[]).filter((x): x is string => typeof x === "string") : text(k)?.split(",").map((s) => s.trim()).filter(Boolean));
    const category = text("status_category");
    const filters: JiraFilters = { project: text("project"), type: text("type"), assignee: text("assignee"), sprint: text("sprint"), labels: list("labels"), text: text("text"),
      status_category: category === "new" || category === "indeterminate" || category === "done" ? category as StatusCategory : undefined };
    if (action === "jira-issues") return json(res, 200, await listJiraIssues(store, project, filters, text("jql") ?? "", text("next") ?? null));
    const result = await importFromJira(store, ctx.actor, project, { ...filters, keys: list("keys"), jql: text("jql"), status: body.status === "todo" ? "todo" : "backlog", comment: body.comment === true, transition: text("transition") });
    ctx.sessions.requestSchedule(`imported ${result.created.length} Jira issues`);
    return json(res, 200, result);
  }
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
