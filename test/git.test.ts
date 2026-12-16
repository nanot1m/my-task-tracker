import { mkdtempSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gitInfo } from "../src/git.js";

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
  });
});
