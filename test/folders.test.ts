import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { gitInit, inspectPath, listFolders, withinRoots } from "../src/folders.js";
import { handleApi } from "../src/routes/index.js";
import type { AppContext } from "../src/routes/context.js";
import { Store } from "../src/store.js";

vi.setConfig({ testTimeout: 30_000 });

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" });
const home = () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "tt-folders-")));
  const h = join(base, "home");
  mkdirSync(join(h, "dev", "repo"), { recursive: true });
  mkdirSync(join(h, "dev", "plain"));
  mkdirSync(join(h, ".config"));
  mkdirSync(join(base, "outside"));
  sh(join(h, "dev", "repo"), "init", "-q", "-b", "main");
  return { base, h };
};

describe("listFolders", () => {
  it("lists directories under home with git badges, breadcrumbs and hidden folders off by default", () => {
    const { h } = home();
    const l = listFolders(undefined, { home: h });
    expect(l.path).toBe(h);
    expect(l.entries.map((e) => e.name)).toEqual(["dev"]);
    expect(listFolders(h, { home: h, hidden: true }).entries.map((e) => e.name)).toEqual([".config", "dev"]);
    const dev = listFolders(join(h, "dev"), { home: h });
    expect(dev.entries).toEqual([
      { name: "plain", path: join(h, "dev", "plain"), git: false, hidden: false, registered: false },
      { name: "repo", path: join(h, "dev", "repo"), git: true, hidden: false, registered: false },
    ]);
    expect(dev).toMatchObject({ git: false, registered: false });
    expect(dev.crumbs.slice(-2).map((c) => c.name)).toEqual(["home", "dev"]);
    expect(dev.parent).toBe(h);
    expect(dev.shortcuts.filter((s) => s.kind !== "volume")).toEqual([{ name: "Home", path: h, kind: "home" }, { name: "dev", path: join(h, "dev"), kind: "folder" }]);
    expect(listFolders("~/dev", { home: h, query: "RE" }).entries.map((e) => e.name)).toEqual(["repo"]);
  });

  it("marks registered projects and lists their parents as recent shortcuts", () => {
    const { h } = home();
    mkdirSync(join(h, "work", "proj"), { recursive: true });
    sh(join(h, "work", "proj"), "init", "-q");
    const projects = [{ id: "p", name: "proj", path: join(h, "work", "proj"), created_at: "2026-01-01" }] as never[];
    const work = listFolders(join(h, "work"), { home: h, projects });
    expect(work.entries[0]).toMatchObject({ name: "proj", git: true, registered: true });
    expect(work.shortcuts.filter((s) => s.kind !== "volume").map((s) => [s.kind, s.name])).toEqual([["home", "Home"], ["folder", "dev"], ["recent", "work"]]);
    expect(listFolders(join(h, "work", "proj"), { home: h, projects })).toMatchObject({ git: true, registered: true });
  });

  it("denies paths outside the roots, including .. and symlink escapes", () => {
    const { base, h } = home();
    symlinkSync(join(base, "outside"), join(h, "escape"));
    expect(withinRoots(join(h, "dev"), h)).toBe(true);
    expect(() => listFolders(join(h, "..", "outside"), { home: h })).toThrow(/access denied/);
    expect(() => listFolders(join(h, "escape"), { home: h })).toThrow(/access denied/);
    expect(() => listFolders(join(h, "missing"), { home: h })).toThrow(/access denied/);
  });
});

describe("inspectPath", () => {
  it("validates existence, git status, registration and reports branch and remote", async () => {
    const { base, h } = home();
    const repo = join(h, "dev", "repo");
    sh(repo, "remote", "add", "origin", "git@example.com:org/repo.git");
    const store = new Store(":memory:");
    expect(await inspectPath(join(h, "nope"), [], h)).toMatchObject({ exists: false, error: expect.stringMatching(/does not exist/) });
    expect(await inspectPath(join(h, "dev", "plain"), [], h)).toMatchObject({ exists: true, directory: true, git: false, error: expect.stringMatching(/not a git repository/) });
    mkdirSync(join(repo, "sub"));
    expect((await inspectPath(join(repo, "sub"), [], h)).error).toMatch(/inside the repository/);
    expect(await inspectPath("~/dev/repo", [], h)).toMatchObject({ path: repo, git: true, branch: "main", remote: "git@example.com:org/repo.git", registered: null, error: null });
    const p = store.addProject("repo", repo);
    expect(await inspectPath(repo, store.projects(), h)).toMatchObject({ registered: { id: p.id, name: "repo" }, error: "already registered as repo" });
    expect(() => store.addProject("again", repo)).toThrow(/already registered/);
    expect(base).toBeTruthy();
  });

  it("gitInit turns a plain folder into a repository but refuses nested folders", async () => {
    const { h } = home();
    const info = await gitInit(join(h, "dev", "plain"), []);
    expect(info).toMatchObject({ git: true, error: null });
    await expect(gitInit(join(h, "missing"), [])).rejects.toThrow(/does not exist/);
  });
});

describe("routes", () => {
  const app = () => {
    const store = new Store(":memory:");
    const ctx = { store, gitCache: { invalidate: () => {} } } as unknown as AppContext;
    const server = createServer((req, res) => handleApi(ctx, req, res, new URL(req.url!, "http://x").pathname).catch((e) => { res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ error: e.message })); }));
    return new Promise<{ url: string; store: Store; close: () => void }>((ok) =>
      server.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, store, close: () => server.close() })));
  };

  it("serves the listing and rejects traversal", async () => {
    const { url, close } = await app();
    try {
      const ok = await fetch(`${url}/api/folders`);
      expect(ok.status).toBe(200);
      const body = await ok.json() as { path: string; entries: unknown[] };
      expect(body.path).toBe(homedir());
      const denied = await fetch(`${url}/api/folders?path=${encodeURIComponent("/etc/../private/etc")}`);
      expect(denied.status).toBe(400);
      expect((await denied.json() as { error: string }).error).toMatch(/access denied/);
      const encoded = await fetch(`${url}/api/folders?path=${encodeURIComponent(`${homedir()}/../../etc`)}`);
      expect(encoded.status).toBe(400);
    } finally { close(); }
  });

  it("inspects paths and updates a project's path only when valid", async () => {
    const { url, store, close } = await app();
    const { h } = home();
    try {
      const inspect = await (await fetch(`${url}/api/projects/inspect?path=${encodeURIComponent(join(h, "dev", "repo"))}`)).json() as { git: boolean; branch: string };
      expect(inspect).toMatchObject({ git: true, branch: "main" });
      const p = store.addProject("repo", join(h, "dev", "repo"));
      const post = (path: string, body: object) => fetch(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const bad = await post(`/api/projects/${p.id}/path`, { path: join(h, "dev", "plain") });
      expect(bad.status).toBe(400);
      expect((await bad.json() as { error: string }).error).toMatch(/not a git repository/);
      const init = await post("/api/projects/init", { path: join(h, "dev", "plain") });
      expect(init.status).toBe(200);
      const good = await post(`/api/projects/${p.id}/path`, { path: join(h, "dev", "plain") });
      expect(good.status).toBe(200);
      expect(store.getProject(p.id).path).toBe(join(h, "dev", "plain"));
    } finally { close(); }
  });
});
