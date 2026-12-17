import { mkdtempSync, writeFileSync, existsSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blocker, cleanupBranch, type PrInfo } from "../src/merge.js";
import { Store } from "../src/store.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "a@x", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "a@x" } }).toString().trim();

const ready: PrInfo = { state: "OPEN", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", headRefName: "task/abc", statusCheckRollup: [{ name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }] };

describe("blocker", () => {
  it("accepts a green, conflict-free PR", () => expect(blocker(ready)).toBeNull());
  it("accepts a PR without checks", () => expect(blocker({ ...ready, statusCheckRollup: null })).toBeNull());
  it("names failing checks", () => expect(blocker({ ...ready, statusCheckRollup: [{ name: "lint", status: "COMPLETED", conclusion: "FAILURE" }] })).toMatch(/checks failed: lint/));
  it("waits for running checks", () => expect(blocker({ ...ready, statusCheckRollup: [{ name: "ci", status: "IN_PROGRESS", conclusion: null }] })).toMatch(/still running: ci/));
  it("handles commit statuses", () => expect(blocker({ ...ready, statusCheckRollup: [{ context: "build", state: "FAILURE" }] })).toMatch(/checks failed: build/));
  it("refuses conflicts, drafts, closed and protected", () => {
    expect(blocker({ ...ready, mergeable: "CONFLICTING" })).toMatch(/conflicts/);
    expect(blocker({ ...ready, isDraft: true })).toMatch(/draft/);
    expect(blocker({ ...ready, state: "CLOSED" })).toMatch(/closed/);
    expect(blocker({ ...ready, state: "MERGED" })).toBe("already merged");
    expect(blocker({ ...ready, mergeStateStatus: "BLOCKED" })).toMatch(/branch protection/);
  });
});

describe("cleanupBranch", () => {
  it("removes the task worktree and branch, keeping the main checkout", async () => {
    const repo = mkdtempSync(join(tmpdir(), "tt-merge-"));
    sh(repo, "init", "-q", "-b", "master");
    writeFileSync(join(repo, "a.txt"), "1");
    sh(repo, "add", "a.txt");
    sh(repo, "commit", "-q", "-m", "first");
    const wt = join(realpathSync(mkdtempSync(join(tmpdir(), "tt-wt-"))), "repo-abc");
    sh(repo, "worktree", "add", "-q", "-b", "task/abc", wt);
    writeFileSync(join(wt, "b.txt"), "dirty");
    expect(await cleanupBranch(repo, "task/abc")).toEqual([`worktree ${wt}`, "branch task/abc"]);
    expect(existsSync(wt)).toBe(false);
    expect(sh(repo, "branch", "--list", "task/abc")).toBe("");
    expect(sh(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("master");
    expect(await cleanupBranch(repo, "task/abc")).toEqual([]);
  });
});

describe("project auto_merge", () => {
  it("defaults off and toggles", () => {
    const s = new Store(":memory:");
    const p = s.addProject("p", "/tmp/p");
    expect(p.auto_merge).toBe(false);
    expect(s.setAutoMerge(p.id, true).auto_merge).toBe(true);
    expect(s.findProject("p")?.auto_merge).toBe(true);
    expect(s.setAutoMerge(p.id, false).auto_merge).toBe(false);
  });
  it("tracks events after an id", () => {
    const s = new Store(":memory:");
    const last = s.lastEventId();
    s.addProject("p", "/tmp/p");
    const t = s.create("human:a", { title: "x" });
    s.setStatus("agent:1", t.id, "done");
    const ev = s.eventsAfter(last);
    expect(ev.map((e) => e.kind)).toEqual(["created", "status"]);
    expect(s.eventsAfter(s.lastEventId())).toEqual([]);
  });
});
