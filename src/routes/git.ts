import { StoreError } from "../store.js";
import { GIT_ACTIONS, LOG_PAGE, gitAction, type GitAction } from "../git.js";
import { json, notAllowed, notFound, readBody, type Resource } from "./context.js";
import { UPDATE_ACTION } from "../autoupdate.js";

export const git: Resource = async ({ req, res, method, path, url, ctx }) => {
  const { store, gitCache, actor } = ctx;
  const gm = /^\/api\/projects\/([^/]+)\/git$/.exec(path);
  if (method === "GET" && gm) return json(res, 200, await gitCache.info(store.getProject(gm[1]!).path, url.searchParams.has("refresh")));
  const gam = /^\/api\/projects\/([^/]+)\/git\/([\w-]+)$/.exec(path);
  if (!gam) return false;
  const project = store.getProject(gam[1]!);
  const action = gam[2]!;
  if (method === "GET" && action === "events") return json(res, 200, store.gitEvents(project.id));
  if (method === "GET" && action === "log") return json(res, 200, await gitCache.log(project.path, Number(url.searchParams.get("skip") ?? 0), Number(url.searchParams.get("limit") ?? LOG_PAGE)));
  if (method !== "POST") return notAllowed(res);
  if (action === UPDATE_ACTION) {
    await ctx.mainUpdater.start(project.id, actor);
    const last = store.gitEvents(project.id, 1)[0];
    return json(res, 200, { output: last?.body ?? "", ok: last?.ok ?? true, info: await gitCache.info(project.path, true), events: store.gitEvents(project.id) });
  }
  if (!GIT_ACTIONS.includes(action as GitAction)) return notFound(res);
  const body = await readBody(req);
  const input = { branch: typeof body.branch === "string" ? body.branch : undefined, path: typeof body.path === "string" ? body.path : undefined, message: typeof body.message === "string" ? body.message : undefined };
  const target = input.branch ?? input.path ?? "";
  try {
    const output = await gitAction(project.path, action as GitAction, input);
    store.logGitAction(project.id, actor, action, [target, output].filter(Boolean).join(": "), true);
    gitCache.invalidate(project.path);
    return json(res, 200, { output, info: await gitCache.info(project.path, true), events: store.gitEvents(project.id) });
  } catch (e) {
    if (e instanceof StoreError) store.logGitAction(project.id, actor, action, [target, e.message].filter(Boolean).join(": "), false);
    throw e;
  }
};
