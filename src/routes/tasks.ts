import { StoreError, STATUSES, AGENTS, type Agent, type Status } from "../store.js";
import { validateHooks, type TaskHook } from "../hooks.js";
import { taskChanges } from "../git.js";
import { mergeTaskPr } from "../merge.js";
import { deleteTask } from "../delete.js";
import { createReadStream, statSync } from "node:fs";
import { basename } from "node:path";
import { artifactContentType, artifactRoots, MAX_ARTIFACT_BYTES, resolveArtifactPath } from "../artifacts.js";
import { json, notAllowed, notFound, readBody, type Resource } from "./context.js";
import { assertModel } from "../sessions/guards.js";

export const tasks: Resource = async ({ req, res, method, path, url, ctx }) => {
  const { store, sessions, prStatus, actor } = ctx;
  if (method === "POST" && path === "/api/tasks") {
    const body = await readBody(req);
    return json(res, 200, store.create(actor, {
      title: String(body.title ?? ""),
      description: typeof body.description === "string" ? body.description : undefined,
      type: body.type === "issue" || body.type === "jira" ? body.type : undefined,
      source_url: typeof body.source_url === "string" ? body.source_url : undefined,
      source_id: typeof body.source_id === "string" ? body.source_id : undefined,
      project: typeof body.project === "string" ? body.project : undefined,
      depends_on: body.depends_on as string[] | undefined,
      parent_id: typeof body.parent_id === "string" ? body.parent_id : undefined,
      status: body.status === "todo" || body.status === "backlog" ? body.status : undefined,
      auto_merge: typeof body.auto_merge === "boolean" ? body.auto_merge : undefined,
      hooks: body.hooks as TaskHook[] | undefined,
    }));
  }
  const qm = /^\/api\/tasks\/([^/]+)\/queue\/([^/]+)$/.exec(path);
  if (qm && method === "DELETE") { sessions.removePending(qm[1]!, qm[2]!); return json(res, 200, { ok: true }); }
  const m = /^\/api\/tasks\/([^/]+)(?:\/([\w-]+))?$/.exec(path);
  if (!m) return false;
  const [, id = "", action] = m;
  if (method === "GET" && !action) return json(res, 200, { ...store.get(id), events: store.events(id) });
  if (method === "GET" && action === "changes") {
    const task = store.get(id);
    return json(res, 200, task.project_id ? await taskChanges(store.getProject(task.project_id).path, task.id) : null);
  }
  if (method === "GET" && action === "activity") {
    return json(res, 200, {
      items: sessions.conversation(id, true),
      runs: store.sessionsForTask(id).map(({ id, agent, status, started_at }) => ({ id, agent, status, started_at })),
    });
  }
  if (method === "GET" && action === "file") {
    const task = store.get(id);
    const roots = artifactRoots(task.project_id ? store.getProject(task.project_id) : null, task.id, ctx.worktreeDir);
    const file = resolveArtifactPath(url.searchParams.get("path") ?? "", roots);
    if (!file) return json(res, 403, { error: "path is not a file under the project or the task worktree" });
    const size = statSync(file).size;
    if (size > MAX_ARTIFACT_BYTES) return json(res, 413, { error: "file too large to serve" });
    res.writeHead(200, {
      "content-type": artifactContentType(file), "content-length": size, "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'",
      ...(url.searchParams.has("download") ? { "content-disposition": `attachment; filename="${encodeURIComponent(basename(file))}"` } : {}),
    });
    createReadStream(file).pipe(res);
    return true;
  }
  if (method === "GET" && action === "conversation") return json(res, 200, sessions.conversation(id));
  if (method === "GET" && action === "polls") return json(res, 200, store.polls(id));
  if (method === "DELETE" && !action) return json(res, 200, deleteTask(store, actor, id, ctx.worktreeDir));
  if (method !== "POST") return notAllowed(res);
  const body = await readBody(req);
  const message = typeof body.message === "string" ? body.message : undefined;
  const current = () => store.board().find((t) => t.id === id) ?? store.get(id);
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
    case "artifact": return json(res, 200, store.addArtifact(actor, id, String(body.url ?? ""), typeof body.label === "string" ? body.label : undefined));
    case "remove-artifact": return json(res, 200, store.removeArtifact(actor, id, String(body.url ?? "")));
    case "dependencies": return json(res, 200, store.setDependencies(actor, id, body.depends_on as string[]));
    case "auto-merge": {
      if (typeof body.enabled !== "boolean") throw new StoreError("enabled must be true or false");
      return json(res, 200, store.setTaskAutoMerge(actor, id, body.enabled));
    }
    case "agent-model": {
      const agent = body.agent === null ? null : body.agent as Agent;
      if (agent !== null && !AGENTS.includes(agent)) throw new StoreError(`invalid agent ${String(agent)}; expected ${AGENTS.join(" or ")}`);
      const model = body.model == null || body.model === "" ? null : body.model;
      assertModel(model ?? undefined);
      store.setAgentModel(actor, id, agent, model as string | null, body.subtasks === true);
      return json(res, 200, current());
    }
    case "hooks": return json(res, 200, store.setHooks(actor, id, validateHooks(body.hooks)));
    case "workflow": {
      if (body.workflow_id !== null && typeof body.workflow_id !== "string") throw new StoreError("workflow_id must be a string or null");
      return json(res, 200, store.setTaskWorkflow(actor, id, body.workflow_id));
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
      const agent = body.agent == null ? undefined : body.agent as Agent;
      if (agent !== undefined && !AGENTS.includes(agent)) throw new StoreError(`invalid agent ${String(agent)}; expected ${AGENTS.join(" or ")}`);
      return json(res, 200, sessions.run(actor, id, { parent, agent, onResolved: action === "resolve" ? () => void prStatus.refreshTask(id) : undefined, model: body.model as string | undefined }));
    }
    case "cancel-queue": return json(res, 200, sessions.cancelQueued(actor, id));
    case "workflow-step": {
      if (body.action !== "skip" && body.action !== "retry") throw new StoreError("action must be skip or retry");
      return json(res, 200, store.runView(sessions.workflowStep(actor, id, body.action).id));
    }
    case "stop": {
      const s = store.activeSessions().find((x) => x.task_id === id);
      if (!s) throw new StoreError(`task ${id} has no running session`);
      return json(res, 200, sessions.signal(s.id, "stop"));
    }
    case "merge": { const task = await mergeTaskPr(store, actor, id, { onMerged: ctx.onMerged }); void prStatus.refreshTask(id); return json(res, 200, task); }
    case "retry-resolve": { store.requestResolveRetry(actor, id); sessions.schedule(); return json(res, 200, current()); }
    case "pr-refresh": await prStatus.refreshTask(id); return json(res, 200, current());
    case "claim": return json(res, 200, store.claim(actor, id));
    case "release": return json(res, 200, store.release(actor, id));
    case "unassign": return json(res, 200, store.unassign(actor, id));
    case "resume": return json(res, 200, sessions.message(id, "The server restarted and your previous session was lost. Continue the task from where you left off.", actor));
    case "message": {
      if (!message) throw new StoreError("message is required");
      const from = typeof body.actor === "string" && body.actor ? body.actor : actor;
      return json(res, 200, sessions.message(id, message, from));
    }
    default: return notFound(res);
  }
};
