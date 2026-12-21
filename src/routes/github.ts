import { checkDestination, cloneRepo, defaultDestinationDir, ghStatus, listRepos, parseRepo, type CloneEvent } from "../github.js";
import { StoreError } from "../store.js";
import { json, notAllowed, readBody, type Resource } from "./context.js";

// Clone progress is streamed as newline-delimited JSON; the project is registered before the final event is written.
export const github: Resource = async ({ req, res, method, path, url, ctx }) => {
  const { store } = ctx;
  if (path === "/api/github/status") return method === "GET" ? json(res, 200, await ghStatus()) : notAllowed(res);
  if (path === "/api/github/repos") return method === "GET" ? json(res, 200, await listRepos()) : notAllowed(res);
  if (path === "/api/github/destination") {
    if (method !== "GET") return notAllowed(res);
    const repo = url.searchParams.get("repo") ?? "";
    const dir = url.searchParams.get("dir") ?? defaultDestinationDir(store.projects());
    if (!repo.trim()) return json(res, 200, { path: "", exists: false, inspection: null, error: null, dir });
    try { return json(res, 200, { ...(await checkDestination(dir, parseRepo(repo), store.projects())), dir }); }
    catch (e) { if (e instanceof StoreError) return json(res, 200, { path: "", exists: false, inspection: null, error: e.message, dir }); throw e; }
  }
  if (path !== "/api/projects/import") return false;
  if (method !== "POST") return notAllowed(res);
  const body = await readBody(req);
  const repo = String(body.repo ?? "");
  const dir = typeof body.dir === "string" && body.dir.trim() ? body.dir : defaultDestinationDir(store.projects());
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : parseRepo(repo).name;
  if (store.findProject(name)) throw new StoreError(`project ${name} already exists`);
  res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-cache" });
  const write = (e: CloneEvent | { type: "registered"; project: unknown }) => res.write(`${JSON.stringify(e)}\n`);
  const aborted = new AbortController();
  req.on("close", () => { if (!res.writableEnded) aborted.abort(); });
  try {
    await cloneRepo(repo, {
      dir, install: body.install === true, projects: store.projects(), signal: aborted.signal,
      onEvent: (e) => { write(e); if (e.type === "done") write({ type: "registered", project: store.addProject(name, e.path) }); },
    });
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    write({ type: "error", message: e.message, fix: (e as { fix?: string | null }).fix ?? undefined });
  }
  res.end();
  return true;
};
