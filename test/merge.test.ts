import { summarizePr } from "../src/prstatus.js";
import { checkReviews } from "../src/review.js";
import { mkdtempSync, writeFileSync, existsSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AutoMerger, blocker, cleanupBranch, type PrInfo } from "../src/merge.js";
import { Store, isWaiting, mergeBody, parseMerge, type MergeDecision } from "../src/store.js";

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

describe("merge decisions", () => {
  const url = "https://github.com/o/r/pull/7";
  it("round-trips through the event body", () => {
    const cases: MergeDecision[] = [
      { outcome: "merged", auto: true, reason: null, url },
      { outcome: "merged", auto: false, reason: null, url },
      { outcome: "skipped", auto: true, reason: "checks still running: ci, lint", url },
      { outcome: "failed", auto: false, reason: "gh failed: branch protection (details)", url },
    ];
    for (const d of cases) expect(parseMerge(mergeBody(d))).toEqual(d);
    expect(parseMerge("some unrelated update")).toBeNull();
  });
  it("records a merge event, updates last_update and surfaces it on the board", () => {
    const s = new Store(":memory:");
    s.addProject("p", "/tmp/p");
    const t = s.create("human:a", { title: "x" });
    s.addArtifact("agent:1", t.id, url, "PR");
    expect(s.board().find((b) => b.id === t.id)?.merge).toBeNull();
    s.recordMerge("system", t.id, { outcome: "skipped", auto: true, reason: "PR is a draft", url });
    expect(s.events(t.id).at(-1)).toMatchObject({ kind: "merge", actor: "system", body: `auto-merge skipped: PR is a draft (${url})` });
    expect(s.get(t.id).last_update).toBe(`auto-merge skipped: PR is a draft (${url})`);
    s.recordMerge("system", t.id, { outcome: "merged", auto: true, reason: null, url });
    expect(s.board().find((b) => b.id === t.id)?.merge).toEqual({ outcome: "merged", auto: true, reason: null, url });
  });
});

describe("autoMergeCandidates", () => {
  const url = "https://github.com/o/r/pull/7";
  it("lists open auto-merge tasks with an unmerged PR, whatever their last merge event", () => {
    const s = new Store(":memory:");
    const p = s.addProject("p", "/tmp/p");
    const fresh = s.create("human:a", { title: "fresh", auto_merge: true, project_id: p.id });
    const skipped = s.create("human:a", { title: "skipped", auto_merge: true, project_id: p.id });
    const merged = s.create("human:a", { title: "merged", auto_merge: true, project_id: p.id });
    const off = s.create("human:a", { title: "off", auto_merge: false, project_id: p.id });
    const noPr = s.create("human:a", { title: "no pr", auto_merge: true, project_id: p.id });
    const manual = s.create("human:a", { title: "manual", auto_merge: true, project_id: p.id });
    for (const t of [fresh, skipped, merged, off, manual]) { s.addArtifact("agent:1", t.id, url); s.setStatus("agent:1", t.id, "in_review"); }
    s.setStatus("agent:1", noPr.id, "in_review");
    s.recordMerge("system", skipped.id, { outcome: "skipped", auto: true, reason: "PR is a draft", url });
    s.recordMerge("system", merged.id, { outcome: "merged", auto: true, reason: null, url });
    s.setStatus("human:a", manual.id, "done");
    expect(s.autoMergeCandidates().map((c) => c.task.id)).toEqual([fresh.id, skipped.id]);
    expect(s.lastMerge(skipped.id)?.reason).toBe("PR is a draft");
    expect(s.lastMerge(fresh.id)).toBeNull();
  });
});

it.each(["CLOSED", "OPEN", "MERGED"] as const)("keeps manual completion separate from a %s PR", (state) => {
  const path = join(mkdtempSync(join(tmpdir(), "tt-done-")), "tasks.db");
  const url = "https://github.com/o/r/pull/7";
  let s = new Store(path);
  const project = s.addProject("p", "/tmp/p");
  s.setAutoMerge(project.id, true);
  const { id } = s.create("human:a", { title: "review", project_id: project.id });
  s.addArtifact("agent:1", id, url);
  s.setStatus("agent:1", id, "in_review");
  s.putPrStatus(url, summarizePr({ ...ready, state }));
  s.recordMerge("system", id, { outcome: "skipped", auto: true, reason: "checks still running: ci", url });
  expect(s.autoMergeCandidates().map((c) => c.task.id)).toEqual(state === "MERGED" ? [] : [id]);
  s.setStatus("human:a", id, "done");
  expect(s.events(id).at(-1)).toMatchObject({ actor: "human:a", kind: "manual_done" });
  s.close();

  s = new Store(path);
  s.putPrStatus(url, summarizePr({ ...ready, state }));
  checkReviews(s, () => { throw Error("unexpected review"); });
  expect(s.board()[0]).toMatchObject({
    status: "done", merge: { outcome: "skipped" },
    artifacts: [{ url, pr: { state: state.toLowerCase() } }],
  });
  const merger = new AutoMerger(s, () => { throw Error("unexpected merge"); });
  s.setStatus("agent:1", id, "done");
  merger.tick();
  merger.poll();
  expect(merger["busy"].size).toBe(0);
  expect(s.autoMergeCandidates()).toEqual([]);
  s.setStatus("human:a", id, "todo");
  expect(s.manuallyDone(id)).toBe(false);
  s.close();
});
