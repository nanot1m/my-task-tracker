import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveConfig } from "vite";
import { describe, expect, it } from "vitest";
import { cleanupTask, releaseWorktree } from "../../src/sessions/cleanup.js";
import { prepareWorktree } from "../../src/sessions/worktree.js";
import { Store, StoreError } from "../../src/store.js";

const env = { ...process.env, GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "a@x", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "a@x" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", env }).toString().trim();
const npm = (cwd: string, ...args: string[]) =>
  execFileSync("npm", [...args, "--offline", "--no-audit", "--no-fund", "--loglevel=error"], { cwd, stdio: "pipe", env }).toString();
const dep = (root: string) => join(root, "node_modules", "dep");
const version = (root: string) => JSON.parse(readFileSync(join(dep(root), "package.json"), "utf8")).version as string;
const body = (root: string) => readFileSync(join(dep(root), "index.js"), "utf8");

const tarball = (dir: string, ver: string) => {
  const src = join(dir, `src-${ver}`, "package");
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, "package.json"), JSON.stringify({ name: "dep", version: ver }));
  writeFileSync(join(src, "index.js"), `module.exports = "${ver}";`);
  const out = join(dir, `dep-${ver}.tgz`);
  execFileSync("tar", ["-czf", out, "-C", join(dir, `src-${ver}`), "package"]);
  return out;
};

const setup = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "tt-iso-")));
  const repo = join(dir, "repo");
  git(dir, "init", "-q", "-b", "master", repo);
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "app", version: "1.0.0", private: true }));
  writeFileSync(join(repo, ".gitignore"), "node_modules\n.vite\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  mkdirSync(dep(repo), { recursive: true });
  writeFileSync(join(dep(repo), "package.json"), JSON.stringify({ name: "dep", version: "0.0.1" }));
  writeFileSync(join(dep(repo), "index.js"), "main checkout");
  const store = new Store(":memory:");
  const project = store.addProject("demo", repo);
  const o = { worktreeDir: join(dir, "wt"), fallbackCwd: dir };
  const prepare = (id: string) => prepareWorktree(store.get(id), project, o);
  return { dir, repo, store, project, o, prepare };
};

const notLinked = (root: string) => expect(lstatSync(join(root, "node_modules"), { throwIfNoEntry: false })?.isSymbolicLink() ?? false).toBe(false);

const mainIntact = (repo: string) => {
  expect(lstatSync(join(repo, "node_modules")).isDirectory()).toBe(true);
  expect(version(repo)).toBe("0.0.1");
  expect(body(repo)).toBe("main checkout");
};

describe("worktree dependency isolation", () => {
  it("lets two worktrees install, modify and remove different versions without touching each other or the main checkout", () => {
    const { dir, repo, store, prepare } = setup();
    const a = prepare(store.create("human:a", { title: "a" }).id);
    const b = prepare(store.create("human:a", { title: "b" }).id);
    expect(a.cwd).not.toBe(b.cwd);
    notLinked(a.cwd);
    notLinked(b.cwd);
    if (existsSync(dep(a.cwd))) {
      expect(version(a.cwd)).toBe("0.0.1");
      writeFileSync(join(dep(a.cwd), "index.js"), "edited clone");
      expect(body(b.cwd)).toBe("main checkout");
      mainIntact(repo);
    }

    npm(a.cwd, "install", tarball(dir, "1.0.0"));
    npm(b.cwd, "install", tarball(dir, "2.0.0"));
    expect(lstatSync(join(a.cwd, "node_modules")).isDirectory()).toBe(true);
    expect(lstatSync(dep(a.cwd)).isDirectory()).toBe(true);
    expect(version(a.cwd)).toBe("1.0.0");
    expect(version(b.cwd)).toBe("2.0.0");
    mainIntact(repo);

    writeFileSync(join(dep(a.cwd), "index.js"), "patched in a");
    expect(body(b.cwd)).toBe('module.exports = "2.0.0";');
    mainIntact(repo);

    npm(b.cwd, "uninstall", "dep");
    expect(existsSync(dep(b.cwd))).toBe(false);
    expect(version(a.cwd)).toBe("1.0.0");
    expect(body(a.cwd)).toBe("patched in a");
    mainIntact(repo);

    rmSync(join(a.cwd, "node_modules"), { recursive: true });
    expect(existsSync(join(a.cwd, "node_modules"))).toBe(false);
    mainIntact(repo);
    expect(git(repo, "status", "--porcelain")).toBe("");
  }, 60_000);

  it("detaches only the legacy link to the main checkout's node_modules, even when its target is gone", () => {
    const { repo, store, prepare } = setup();
    const id = store.create("human:a", { title: "a" }).id;
    const { cwd } = prepare(id);
    const mods = join(cwd, "node_modules");
    const reset = () => rmSync(mods, { recursive: true, force: true });

    reset();
    symlinkSync(join(repo, "node_modules"), mods, "dir");
    writeFileSync(join(repo, "node_modules", "sentinel"), "intact");
    expect(prepare(id)).toMatchObject({ cwd, resumed: true });
    notLinked(cwd);
    expect(readFileSync(join(repo, "node_modules", "sentinel"), "utf8")).toBe("intact");
    mainIntact(repo);

    reset();
    renameSync(join(repo, "node_modules"), join(repo, "node_modules.bak"));
    symlinkSync(join(repo, "node_modules"), mods, "dir");
    prepare(id);
    expect(lstatSync(mods, { throwIfNoEntry: false })).toBeUndefined();
    renameSync(join(repo, "node_modules.bak"), join(repo, "node_modules"));

    const elsewhere = join(repo, "node_modules.bak");
    symlinkSync(elsewhere, mods, "dir");
    prepare(id);
    expect(readlinkSync(mods)).toBe(elsewhere);
    rmSync(mods);

    mkdirSync(mods);
    writeFileSync(join(mods, "local"), "mine");
    prepare(id);
    expect(readFileSync(join(mods, "local"), "utf8")).toBe("mine");
  });

  it("resolves the Vite cache inside each worktree's web directory", async () => {
    const { store, prepare } = setup();
    const configFile = join(process.cwd(), "web", "vite.config.ts");
    const roots = ["a", "b"].map((t) => join(prepare(store.create("human:a", { title: t }).id).cwd, "web"));
    for (const root of roots) mkdirSync(root);
    const dirs = await Promise.all(roots.map(async (root) => (await resolveConfig({ configFile, root, logLevel: "silent" }, "serve")).cacheDir));
    expect(dirs).toEqual(roots.map((root) => join(root, ".vite")));
    expect(new Set(dirs).size).toBe(2);
  });

  it("reports a failed worktree checkout without leaving a registration behind", () => {
    const { dir, repo, store, project } = setup();
    const t = store.create("human:a", { title: "a" });
    const worktreeDir = join(dir, "blocked");
    writeFileSync(worktreeDir, "not a directory");
    expect(() => prepareWorktree(t, project, { worktreeDir, fallbackCwd: dir })).toThrow(StoreError);
    expect(() => prepareWorktree(t, project, { worktreeDir, fallbackCwd: dir })).toThrow(/could not create worktree/);
    expect(git(repo, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree "))).toEqual([`worktree ${repo}`]);
    // git creates the branch before the checkout fails; the retry adopts it as a fresh start.
    expect(git(repo, "branch", "--list", `task/${t.id}`)).toContain(`task/${t.id}`);
    rmSync(worktreeDir);
    expect(prepareWorktree(t, project, { worktreeDir, fallbackCwd: dir })).toMatchObject({ cwd: join(worktreeDir, `demo-${t.id}`), resumed: false });
    mainIntact(repo);
  });

  it("removes a worktree with its own node_modules and leaves the main checkout and sibling untouched", () => {
    const { dir, repo, store, prepare, o } = setup();
    const ta = store.create("human:a", { title: "a" });
    const tb = store.create("human:a", { title: "b" });
    const a = prepare(ta.id);
    const b = prepare(tb.id);
    npm(a.cwd, "install", tarball(dir, "1.0.0"));
    npm(b.cwd, "install", tarball(dir, "2.0.0"));
    git(a.cwd, "add", "package.json", "package-lock.json");
    git(a.cwd, "commit", "-q", "-m", "deps");

    store.setStatus("human:a", ta.id, "done");
    const r = cleanupTask(store, repo, ta.id, { patchDir: join(dir, "patches") });
    expect(r.errors).toEqual([]);
    expect(r.removed).toEqual([`worktree ${a.cwd}`, `branch task/${ta.id}`]);
    expect(existsSync(a.cwd)).toBe(false);
    expect(version(b.cwd)).toBe("2.0.0");
    mainIntact(repo);

    const session = { task_id: tb.id, cwd: b.cwd } as Parameters<typeof releaseWorktree>[2];
    releaseWorktree(store, o.worktreeDir, session);
    expect(existsSync(b.cwd)).toBe(true);
    git(b.cwd, "add", "package.json", "package-lock.json");
    git(b.cwd, "commit", "-q", "-m", "deps");
    releaseWorktree(store, o.worktreeDir, session);
    expect(existsSync(b.cwd)).toBe(false);
    expect(git(repo, "branch", "--list", `task/${tb.id}`)).toContain(`task/${tb.id}`);
    mainIntact(repo);
  }, 60_000);
});
