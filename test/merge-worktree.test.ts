import { existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[][] = [];
const pr = { state: "OPEN", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", headRefName: "task/abc", statusCheckRollup: null };
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return {
    ...real,
    execFile: (cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, out: { stdout: string; stderr: string }) => void) => {
      calls.push([cmd, ...args]);
      cb(null, { stdout: cmd === "gh" && args[1] === "view" ? JSON.stringify(pr) : "", stderr: "" });
    },
  };
});

const { execFileSync } = await import("node:child_process");
const { mergeTaskPr } = await import("../src/merge.js");
const { Store } = await import("../src/store.js");

const env = { ...process.env, GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "a@x", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "a@x" };
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", env }).toString().trim();
const url = "https://github.com/o/r/pull/7";
const mergeCall = () => calls.find((c) => c[0] === "gh" && c[2] === "merge")!;

describe("mergeTaskPr with a local worktree", () => {
  let s: InstanceType<typeof Store>;
  let repo: string;
  let wt: string;
  let taskId: string;
  beforeEach(() => {
    s = new Store(":memory:");
    calls.length = 0;
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "tt-merge-")));
    repo = join(dir, "repo");
    sh(dir, "init", "-q", "-b", "master", repo);
    writeFileSync(join(repo, "a.txt"), "1");
    sh(repo, "add", "a.txt");
    sh(repo, "commit", "-q", "-m", "first");
    const p = s.addProject("p", repo);
    const t = s.create("human:a", { title: "x", project_id: p.id });
    taskId = t.id;
    wt = join(dir, "wt");
    sh(repo, "worktree", "add", "-q", "-b", `task/${t.id}`, wt);
    s.addArtifact("agent:1", t.id, url);
  });
  afterEach(() => s.close());

  it("removes an idle worktree before merging so gh can delete the branch", async () => {
    writeFileSync(join(wt, "a.txt"), "edited");
    const task = await mergeTaskPr(s, "human:a", taskId);
    expect(task.status).toBe("done");
    expect(mergeCall()).toContain("--delete-branch");
    expect(existsSync(wt)).toBe(false);
    expect(sh(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads")).toBe("master");
    expect(s.events(taskId).map((e) => e.body)).toContainEqual(expect.stringMatching(/^saved uncommitted changes to /));
  });

  it("leaves a worktree with a live session alone and merges without deleting the branch", async () => {
    s.createSession(taskId, wt);
    const task = await mergeTaskPr(s, "human:a", taskId);
    expect(task.status).toBe("done");
    expect(mergeCall()).not.toContain("--delete-branch");
    expect(existsSync(wt)).toBe(true);
  });
});
