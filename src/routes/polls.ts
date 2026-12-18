import { json, readBody, type Resource } from "./context.js";

export const polls: Resource = async ({ req, res, method, path, ctx }) => {
  const pm = /^\/api\/polls\/([^/]+)\/(vote|close)$/.exec(path);
  if (!pm || method !== "POST") return false;
  const [, pid = "", action] = pm;
  const body = await readBody(req);
  const by = typeof body.actor === "string" && body.actor ? body.actor : ctx.actor;
  if (action === "vote") {
    const options = Array.isArray(body.options) ? body.options.map(Number) : [Number(body.option)];
    return json(res, 200, ctx.store.vote(by, pid, options));
  }
  const poll = ctx.store.closePoll(by, pid);
  const delivery = ctx.sessions.deliver(poll.task_id, `The team answered your poll "${poll.question}": ${poll.result}`);
  return json(res, 200, { poll, ...delivery });
};
