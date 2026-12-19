import { StoreError } from "../store.js";
import { runShell } from "../shell.js";
import { json, notAllowed, readBody, type Resource } from "./context.js";

export const shell: Resource = async ({ req, res, method, path, ctx }) => {
  const m = /^\/api\/projects\/([^/]+)\/shell$/.exec(path);
  if (!m) return false;
  if (method !== "POST") return notAllowed(res);
  const project = ctx.store.resolveProject(decodeURIComponent(m[1]!));
  const body = await readBody(req);
  const actor = typeof body.actor === "string" ? body.actor : ctx.actor;
  const command = typeof body.command === "string" ? body.command : "";
  const input = { command, cwd: typeof body.cwd === "string" ? body.cwd : undefined, timeoutMs: typeof body.timeoutMs === "number" ? body.timeoutMs : undefined };
  const label = (cwd: string | undefined) => (cwd ? `[${cwd}] ` : "") + command;
  try {
    const r = await runShell(project.path, ctx.worktreeDir, input);
    const status = r.timedOut ? "timed out" : r.code === null ? `killed by ${r.signal}` : `exit ${r.code}`;
    ctx.store.logGitAction(project.id, actor, "shell", `${label(input.cwd)} (${status})`, r.code === 0);
    ctx.gitCache.invalidate(project.path);
    ctx.chats.for(project.id).echo({ type: "shell", command, cwd: r.cwd, code: r.code, timedOut: r.timedOut, stdout: r.stdout, stderr: r.stderr });
    return json(res, 200, r);
  } catch (e) {
    if (e instanceof StoreError) ctx.store.logGitAction(project.id, actor, "shell", `${label(input.cwd)} (${e.message})`, false);
    throw e;
  }
};
