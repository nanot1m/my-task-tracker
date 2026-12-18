import { mkdtempSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { gitAction, gitInfo } from "../src/git.js";

vi.setConfig({ testTimeout: 30_000 });

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "a@x", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "a@x" } });

describe("gitInfo", () => {
  it("rejects non-repos", async () => {
    await expect(gitInfo(mkdtempSync(join(tmpdir(), "tt-git-")))).rejects.toThrow(/not a git repository/);
  });

  it("reports branch, files and history with branch markers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tt-git-"));
    sh(dir, "init", "-q", "-b", "master");
    expect((await gitInfo(dir)).commits).toEqual([]);
    writeFileSync(join(dir, "a.txt"), "1");
    sh(dir, "add", "a.txt");
    sh(dir, "commit", "-q", "-m", "first");
    sh(dir, "branch", "task/abc");
    writeFileSync(join(dir, "a.txt"), "2");
    writeFileSync(join(dir, "b.txt"), "new");
    const info = await gitInfo(dir);
    expect(info.branch).toBe("master");
    expect(info.upstream).toBeNull();
    expect(info.files).toEqual([{ status: ".M", path: "a.txt" }, { status: "??", path: "b.txt" }]);
    expect(info.commits).toHaveLength(1);
    expect(info.commits[0]).toMatchObject({ author: "Ann", message: "first", branches: ["master", "task/abc"] });
    expect(info.branches).toEqual(["master", "task/abc"]);
    expect(info.stashes).toBe(0);
  });
});

const repoWithRemote = () => {
  const origin = mkdtempSync(join(tmpdir(), "tt-origin-"));
  sh(origin, "init", "-q", "-b", "master");
  writeFileSync(join(origin, "a.txt"), "1");
  sh(origin, "add", "a.txt");
  sh(origin, "commit", "-q", "-m", "first");
  const dir = mkdtempSync(join(tmpdir(), "tt-clone-"));
  sh(dir, "clone", "-q", origin, ".");
  return { origin, dir };
};

describe("gitAction", () => {
  it("fetches and fast-forwards, refusing dirty or diverged trees", async () => {
    const { origin, dir } = repoWithRemote();
    expect(await gitAction(dir, "pull", {})).toBe("Already up to date.");
    writeFileSync(join(origin, "a.txt"), "2");
    sh(origin, "commit", "-q", "-am", "second");
    writeFileSync(join(dir, "a.txt"), "local");
    await expect(gitAction(dir, "pull", {})).rejects.toThrow(/uncommitted changes/);
    await gitAction(dir, "discard", { path: "a.txt" });
    await gitAction(dir, "fetch", {});
    expect((await gitInfo(dir)).behind).toBe(1);
    await gitAction(dir, "pull", {});
    expect((await gitInfo(dir)).behind).toBe(0);
    writeFileSync(join(dir, "b.txt"), "x");
    sh(dir, "add", "b.txt");
    sh(dir, "commit", "-q", "-m", "mine");
    writeFileSync(join(origin, "c.txt"), "x");
    sh(origin, "add", "c.txt");
    sh(origin, "commit", "-q", "-m", "theirs");
    await expect(gitAction(dir, "pull", {})).rejects.toThrow(/diverged/);
  });

  it("creates, lists and switches branches", async () => {
    const { dir } = repoWithRemote();
    await gitAction(dir, "branch", { branch: "feature" });
    expect((await gitInfo(dir)).branch).toBe("feature");
    await expect(gitAction(dir, "branch", { branch: "feature" })).rejects.toThrow(/already exists/);
    await expect(gitAction(dir, "branch", { branch: "bad name" })).rejects.toThrow(/invalid branch name/);
    await gitAction(dir, "checkout", { branch: "master" });
    expect((await gitInfo(dir)).branch).toBe("master");
    await expect(gitAction(dir, "checkout", { branch: "nope" })).rejects.toThrow(/unknown branch/);
  });

  it("stashes, pops and discards", async () => {
    const { dir } = repoWithRemote();
    await expect(gitAction(dir, "stash", {})).rejects.toThrow(/clean/);
    writeFileSync(join(dir, "a.txt"), "2");
    writeFileSync(join(dir, "new.txt"), "n");
    await gitAction(dir, "stash", { message: "wip" });
    let info = await gitInfo(dir);
    expect(info.files).toEqual([]);
    expect(info.stashes).toBe(1);
    await gitAction(dir, "stash-pop", {});
    info = await gitInfo(dir);
    expect(info.files.map((f) => f.path)).toEqual(["a.txt", "new.txt"]);
    await gitAction(dir, "discard", { path: "new.txt" });
    sh(dir, "add", "a.txt");
    await gitAction(dir, "discard", { path: "a.txt" });
    expect((await gitInfo(dir)).files).toEqual([]);
    await expect(gitAction(dir, "discard", { path: "a.txt" })).rejects.toThrow(/no changes/);
  });
});

it("isolates task edits from the main checkout and retains committed changes after cleanup", async () => {
  const { taskChanges } = await import("../src/git.js");
  const dir = mkdtempSync(join(tmpdir(), "tt-task-"));
  sh(dir, "init", "-b", "main");
  writeFileSync(join(dir, "a"), "base");
  sh(dir, "add", "a");
  sh(dir, "commit", "-m", "base");
  expect(await taskChanges(dir, "abc")).toBeNull();
  const tree = join(dir, "work tree");
  sh(dir, "worktree", "add", "-b", "task/abc", tree);
  writeFileSync(join(dir, "a"), "unrelated");
  writeFileSync(join(tree, "a"), "edit");
  expect((await taskChanges(dir, "abc"))?.diff).toContain("+edit");
  sh(tree, "commit", "-am", "edit");
  sh(dir, "worktree", "remove", tree);
  expect((await taskChanges(dir, "abc"))?.diff).toContain("+edit");
});
