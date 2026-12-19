import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { handleApi } from "../src/routes/index.js";
import type { AppContext } from "../src/routes/context.js";
import { Store } from "../src/store.js";

vi.setConfig({ testTimeout: 30_000 });
vi.mock("../src/shell.js", async (orig) => ({ ...(await orig<typeof import("../src/shell.js")>()), loginPath: () => "" }));

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "A", GIT_AUTHOR_EMAIL: "a@x", GIT_COMMITTER_NAME: "A", GIT_COMMITTER_EMAIL: "a@x" } });

const app = () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "tt-open-")));
  const repo = join(base, "repo"), worktrees = join(base, "worktrees");
  mkdirSync(repo);
  sh(repo, "init", "-q", "-b", "master");
  writeFileSync(join(repo, "a.txt"), "1");
  sh(repo, "add", "a.txt");
  sh(repo, "commit", "-q", "-m", "first");
  const store = new Store(":memory:");
  const p = store.addProject("repo", repo);
  const t = store.create("human:test", { title: "T", project: p.id });
  const ctx = { store, worktreeDir: worktrees, actor: "human:test" } as unknown as AppContext;
  const server = createServer((req, res) => handleApi(ctx, req, res, new URL(req.url!, "http://x").pathname).catch((e) => { res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ error: e.message })); }));
  return new Promise<{ url: string; store: Store; repo: string; worktrees: string; t: typeof t; close: () => void }>((ok) =>
    server.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, store, repo, worktrees, t, close: () => server.close() })));
};
const post = (url: string, body: object = {}) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("worktree routes", () => {
  it("reports a missing worktree, creates it from the task branch, and refuses to open paths outside the allowed roots", async () => {
    const { url, store, repo, worktrees, t, close } = await app();
    try {
      const path = join(worktrees, `repo-${t.id}`);
      expect(await (await fetch(`${url}/api/tasks/${t.id}/worktree`)).json()).toEqual({ path, exists: false, branch: null });
      expect((await post(`${url}/api/tasks/${t.id}/open`)).status).toBe(400);
      const created = await post(`${url}/api/tasks/${t.id}/worktree`);
      expect(created.status).toBe(200);
      expect(await created.json()).toEqual({ path, exists: true, branch: `task/${t.id}` });
      expect(existsSync(join(path, "a.txt"))).toBe(true);
      expect(store.events(t.id).at(-1)?.body).toBe(`created worktree at ${path}`);
      const outside = await post(`${url}/api/open`, { path: join(worktrees, "..") });
      expect(outside.status).toBe(400);
      expect((await outside.json()).error).toMatch(/outside/);
      const noEditor = await post(`${url}/api/open`, { path: repo });
      expect(noEditor.status).toBe(400);
      expect((await noEditor.json()).error).toMatch(/no supported editor/);
      expect((await post(`${url}/api/open`, { path: repo, editor: "code" })).status).toBe(400);
    } finally { close(); }
  });
});
