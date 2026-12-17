import { mkdtempSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gitLog } from "../src/git.js";
import { GitCache } from "../src/gitcache.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "a@x", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "a@x" } });
const repo = (commits: number) => {
  const dir = mkdtempSync(join(tmpdir(), "tt-gitcache-"));
  sh(dir, "init", "-q", "-b", "master");
  for (let i = 1; i <= commits; i++) {
    writeFileSync(join(dir, "a.txt"), String(i));
    sh(dir, "add", "a.txt");
    sh(dir, "commit", "-q", "-m", `c${i}`);
  }
  return dir;
};
const until = async (pred: () => Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await pred()) return true; await new Promise((r) => setTimeout(r, 50)); }
  return pred();
};

describe("gitLog", () => {
  it("paginates with hasMore", async () => {
    const dir = repo(5);
    const p1 = await gitLog(dir, 0, 2);
    expect(p1.commits.map((c) => c.message)).toEqual(["c5", "c4"]);
    expect(p1.hasMore).toBe(true);
    const p3 = await gitLog(dir, 4, 2);
    expect(p3.commits.map((c) => c.message)).toEqual(["c1"]);
    expect(p3.hasMore).toBe(false);
  });
});

describe("GitCache", () => {
  let cache: GitCache;
  afterEach(() => cache?.close());

  it("serves repeated reads from memory and refreshes on force", async () => {
    cache = new GitCache(60_000);
    const dir = repo(1);
    const a = await cache.info(dir);
    expect(await cache.info(dir)).toBe(a);
    writeFileSync(join(dir, "b.txt"), "x");
    expect((await cache.info(dir, true)).files).toEqual([{ status: "??", path: "b.txt" }]);
  });

  it("expires after the ttl so working-tree edits show up", async () => {
    cache = new GitCache(50);
    const dir = repo(1);
    await cache.info(dir);
    writeFileSync(join(dir, "b.txt"), "x");
    await new Promise((r) => setTimeout(r, 80));
    expect((await cache.info(dir)).files).toHaveLength(1);
  });

  it("invalidates when .git changes", async () => {
    cache = new GitCache(60_000);
    const dir = repo(1);
    expect((await cache.info(dir)).commits).toHaveLength(1);
    expect((await cache.log(dir, 0, 10)).commits).toHaveLength(1);
    writeFileSync(join(dir, "a.txt"), "2");
    sh(dir, "commit", "-q", "-am", "second");
    expect(await until(async () => (await cache.info(dir)).commits.length === 2)).toBe(true);
    expect((await cache.log(dir, 0, 10)).commits).toHaveLength(2);
  });

  it("invalidates explicitly", async () => {
    cache = new GitCache(60_000);
    const dir = repo(1);
    await cache.info(dir);
    sh(dir, "branch", "feature");
    cache.invalidate(dir);
    expect((await cache.info(dir)).branches).toEqual(["feature", "master"]);
  });
});
