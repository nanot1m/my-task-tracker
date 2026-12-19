import { detectEditors, guardOpenPath, openInEditor, revealPath, worktreeInfo } from "../editors.js";
import { prepareWorktree } from "../sessions/worktree.js";
import { StoreError } from "../store.js";
import { json, notAllowed, readBody, type Resource } from "./context.js";

export const open: Resource = async ({ req, res, method, path, ctx }) => {
  const { store } = ctx;
  if (path === "/api/editors") return method === "GET" ? json(res, 200, { editors: detectEditors(), platform: process.platform }) : notAllowed(res);
  if (path === "/api/open") {
    if (method !== "POST") return notAllowed(res);
    const body = await readBody(req);
    const target = guardOpenPath(typeof body.path === "string" ? body.path : "", { projects: store.projects(), worktreeDir: ctx.worktreeDir });
    if (body.reveal === true) { await revealPath(target); return json(res, 200, { path: target }); }
    const editor = await openInEditor(target, typeof body.editor === "string" ? body.editor : undefined);
    return json(res, 200, { path: target, editor: editor.id });
  }
  const m = /^\/api\/tasks\/([^/]+)\/(worktree|open)$/.exec(path);
  if (!m) return false;
  const task = store.get(m[1]!);
  const project = task.project_id ? store.getProject(task.project_id) : null;
  if (!project) throw new StoreError(`task ${task.id} has no project`);
  const info = () => worktreeInfo(project, task.id, ctx.worktreeDir);
  if (method === "GET" && m[2] === "worktree") return json(res, 200, info());
  if (method !== "POST") return notAllowed(res);
  if (m[2] === "open") {
    const worktree = info();
    if (!worktree.exists) throw new StoreError(`task ${task.id} has no worktree yet`);
    const body = await readBody(req);
    const editor = await openInEditor(worktree.path, typeof body.editor === "string" ? body.editor : undefined);
    return json(res, 200, { path: worktree.path, editor: editor.id });
  }
  const checkout = prepareWorktree(task, project, { worktreeDir: ctx.worktreeDir, fallbackCwd: project.path });
  store.update(ctx.actor, task.id, `created worktree at ${checkout.cwd}`);
  return json(res, 200, info());
};
