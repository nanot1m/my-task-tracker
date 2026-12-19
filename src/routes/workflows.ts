import { StoreError } from "../store.js";
import { WORKFLOW_TEMPLATES } from "../workflow.js";
import { json, notAllowed, readBody, type Resource } from "./context.js";

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const input = (body: Record<string, unknown>) => ({ name: str(body.name), description: str(body.description), template: str(body.template), document: body.document });

export const workflows: Resource = async ({ req, res, method, path, ctx }) => {
  const { store, actor } = ctx;
  if (path === "/api/workflow-templates") return method === "GET" ? json(res, 200, WORKFLOW_TEMPLATES) : notAllowed(res);
  const pm = /^\/api\/projects\/([^/]+)\/workflows$/.exec(path);
  if (pm) {
    const project = store.resolveProject(decodeURIComponent(pm[1]!));
    if (method === "GET") return json(res, 200, store.workflows(project.id));
    if (method === "POST") return json(res, 200, store.createWorkflow(actor, project.id, input(await readBody(req))));
    return notAllowed(res);
  }
  const m = /^\/api\/workflows\/([^/]+)(?:\/(versions|duplicate))?$/.exec(path);
  if (!m) return false;
  const [, id = "", action] = m;
  if (action === "versions") return method === "GET" ? json(res, 200, store.workflowVersions(id)) : notAllowed(res);
  if (action === "duplicate") {
    if (method !== "POST") return notAllowed(res);
    return json(res, 200, store.duplicateWorkflow(actor, id, str((await readBody(req)).name)));
  }
  if (method === "GET") {
    const raw = new URL(req.url ?? "/", "http://x").searchParams.get("version");
    const version = raw === null ? undefined : Number(raw);
    if (version !== undefined && !Number.isInteger(version)) throw new StoreError("version must be an integer");
    return json(res, 200, store.getWorkflow(id, version));
  }
  if (method === "PUT") return json(res, 200, store.saveWorkflow(actor, id, input(await readBody(req))));
  if (method === "DELETE") return json(res, 200, store.deleteWorkflow(id));
  return notAllowed(res);
};
