import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { cleanupBranch, cleanupTask, listWorktrees, planSweep, runSweep } from "../../src/sessions/cleanup.js";
import { Store } from "../../src/store.js";
import { Cleaner } from "../../src/watchers/cleaner.js";

vi.setConfig({ testTimeout: 30_000 });

const env = { ...process.env, GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "a@x", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "a@x" };
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", env }).toString().trim();
const branches = (repo: string) => sh(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").filter(Boolean).sort();

const setup = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "tt-clean-")));
  const repo = join(dir, "repo");
  const remote = join(dir, "remote.git");
  sh(dir, "init", "-q", "--bare", "-b", "master", remote);
  sh(dir, "clone", "-q", remote, repo);
  writeFileSync(join(repo, "a.txt"), "1");
  sh(repo, "add", "a.txt");
  sh(repo, "commit", "-q", "-m", "first");
  sh(repo, "push", "-q", "-u", "origin", "master");
  const store = new Store(":memory:");
  const project = store.addProject("demo", repo);
  const cfg = { patchDir: join(dir, "patches") };
  const worktree = (branch: string, from = "master") => {
    const wt = join(dir, "wt", branch.replace("/", "-"));
    sh(repo, "worktree", "add", "-q", "-b", branch, wt, from);
    return wt;
  };
  return { dir, repo, remote, store, project, cfg, worktree };
};

describe("cleanupTask", () => {
  it("saves uncommitted changes to a patch, removes the worktree and branch, and records events", () => {
    const { repo, store, cfg, worktree } = setup();
    const t = store.create("human:a", { title: "x" });
    const wt = worktree(`task/${t.id}`);
    writeFileSync(join(wt, "a.txt"), "edited");
    writeFileSync(join(wt, "new.txt"), "draft");
    store.setStatus("human:a", t.id, "done");
    const r = cleanupTask(store, repo, t.id, cfg);
    expect(r.errors).toEqual([]);
    expect(r.removed).toEqual([`worktree ${wt}`, `branch task/${t.id}`]);
    expect(r.patch).toMatch(new RegExp(`^${cfg.patchDir}/task-${t.id}-.*\\.patch$`));
    const patch = readFileSync(r.patch!, "utf8");
    expect(patch).toContain("+edited");
    expect(patch).toContain("new.txt");
    expect(existsSync(wt)).toBe(false);
    expect(branches(repo)).toEqual(["master"]);
    expect(sh(repo, "status", "--porcelain")).toBe("");
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("1");
    const bodies = store.events(t.id).map((e) => e.body);
    expect(bodies).toContain(`saved uncommitted changes to ${r.patch}`);
    expect(bodies).toContain(`cleaned up worktree ${wt}, branch task/${t.id}`);
    sh(repo, "apply", "--check", r.patch!);
  });

  it("removes a worktree whose only extra content is an ignored directory, and keeps ignored paths out of the patch", () => {
    const { repo, store, cfg, worktree } = setup();
    const t = store.create("human:a", { title: "x" });
    const wt = worktree(`task/${t.id}`);
    writeFileSync(join(wt, ".gitignore"), "node_modules\n");
    sh(wt, "add", ".gitignore");
    sh(wt, "commit", "-q", "-m", "ignore");
    symlinkSync(join(repo, "node_modules"), join(wt, "node_modules"));
    mkdirSync(join(repo, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(repo, "node_modules", "pkg", "index.js"), "module.exports = 1");
    expect(cleanupTask(store, repo, t.id, cfg)).toEqual({ removed: [`worktree ${wt}`, `branch task/${t.id}`], patch: null, errors: [] });
    expect(existsSync(wt)).toBe(false);
    expect(branches(repo)).toEqual(["master"]);

    const u = store.create("human:a", { title: "y" });
    const wt2 = worktree(`task/${u.id}`);
    symlinkSync(join(repo, "node_modules"), join(wt2, "node_modules"));
    writeFileSync(join(wt2, "draft.txt"), "wip");
    const r = cleanupTask(store, repo, u.id, cfg);
    expect(r.errors).toEqual([]);
    expect(r.removed).toEqual([`worktree ${wt2}`, `branch task/${u.id}`]);
    const patch = readFileSync(r.patch!, "utf8");
    expect(patch).toContain("draft.txt");
    expect(patch).not.toContain("node_modules");
    sh(repo, "apply", "--check", r.patch!);
  });

  it("removes a clean worktree without writing a patch and is idempotent", () => {
    const { repo, store, cfg, worktree } = setup();
    const t = store.create("human:a", { title: "x" });
    const wt = worktree(`task/${t.id}`);
    sh(wt, "commit", "-q", "--allow-empty", "-m", "work");
    expect(cleanupTask(store, repo, t.id, cfg)).toEqual({ removed: [`worktree ${wt}`, `branch task/${t.id}`], patch: null, errors: [] });
    expect(existsSync(cfg.patchDir)).toBe(false);
    expect(cleanupTask(store, repo, t.id, cfg)).toEqual({ removed: [], patch: null, errors: [] });
    expect(store.events(t.id).filter((e) => e.body.startsWith("cleaned up"))).toHaveLength(1);
  });

  it("deletes the remote branch only when the PR is merged or closed", () => {
    const { repo, remote, store, cfg, worktree } = setup();
    const open = store.create("human:a", { title: "open" });
    const merged = store.create("human:a", { title: "merged" });
    for (const t of [open, merged]) {
      const wt = worktree(`task/${t.id}`);
      sh(wt, "commit", "-q", "--allow-empty", "-m", "work");
      sh(wt, "push", "-q", "-u", "origin", `task/${t.id}`);
      store.addArtifact("agent:1", t.id, `https://github.com/o/r/pull/${t.id === open.id ? 1 : 2}`);
    }
    store.putPrStatus("https://github.com/o/r/pull/2", { state: "merged", checks: { state: "none", total: 0, pending: 0, failed: 0 }, review: "none", mergeability: "unknown", error: null });
    expect(cleanupTask(store, repo, open.id, cfg).removed).not.toContainEqual(expect.stringMatching(/^remote/));
    expect(cleanupTask(store, repo, merged.id, cfg).removed).toContain(`remote branch origin/task/${merged.id}`);
    const remoteBranches = sh(remote, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").sort();
    expect(remoteBranches).toEqual([`task/${open.id}`, "master"].sort());
  });

  it("treats a recorded merge event as a finished PR", () => {
    const { repo, remote, store, cfg, worktree } = setup();
    const t = store.create("human:a", { title: "x" });
    const wt = worktree(`task/${t.id}`);
    sh(wt, "commit", "-q", "--allow-empty", "-m", "work");
    sh(wt, "push", "-q", "-u", "origin", `task/${t.id}`);
    const url = "https://github.com/o/r/pull/9";
    store.addArtifact("agent:1", t.id, url);
    store.recordMerge("human:a", t.id, { outcome: "merged", auto: false, reason: null, url });
    expect(cleanupTask(store, repo, t.id, cfg).removed).toContain(`remote branch origin/task/${t.id}`);
    expect(sh(remote, "for-each-ref", "--format=%(refname:short)", "refs/heads")).toBe("master");
  });

  it("never touches the main checkout or non-task branches", () => {
    const { repo, cfg, worktree } = setup();
    writeFileSync(join(repo, "a.txt"), "main edit");
    const wt = worktree("feature/keep");
    expect(cleanupBranch(repo, "master", { patchDir: cfg.patchDir, remote: true }).errors).toEqual(["master is not a task branch"]);
    expect(cleanupBranch(repo, "feature/keep", { patchDir: cfg.patchDir, remote: true }).removed).toEqual([]);
    expect(existsSync(wt)).toBe(true);
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("main edit");
    expect(branches(repo)).toEqual(["feature/keep", "master"]);
  });

  it("refuses to delete a task branch checked out in the main checkout", () => {
    const { repo, store, cfg } = setup();
    const t = store.create("human:a", { title: "x" });
    sh(repo, "checkout", "-q", "-b", `task/${t.id}`);
    const r = cleanupTask(store, repo, t.id, cfg);
    expect(r.removed).toEqual([]);
    expect(r.errors).toEqual([`branch task/${t.id} is still checked out`]);
    expect(sh(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe(`task/${t.id}`);
  });
});

describe("planSweep and runSweep", () => {
  it("finds orphaned worktrees, stale entries and merged or ownerless branches", () => {
    const { repo, store, project, cfg, worktree } = setup();
    const done = store.create("human:a", { title: "done" });
    const live = store.create("human:a", { title: "live" });
    const busy = store.create("human:a", { title: "busy" });
    const mergedTask = store.create("human:a", { title: "merged" });
    const doneWt = worktree(`task/${done.id}`);
    writeFileSync(join(doneWt, "big.txt"), "x".repeat(2048));
    store.setStatus("human:a", done.id, "cancelled");
    const liveWt = worktree(`task/${live.id}`);
    store.setStatus("human:a", live.id, "in_progress");
    const busyWt = worktree(`task/${busy.id}`);
    store.setStatus("human:a", busy.id, "done");
    store.createSession(busy.id, busyWt);
    const goneWt = worktree("task/gone");
    const staleWt = worktree("task/stale");
    rmSync(staleWt, { recursive: true });
    sh(repo, "branch", "-q", "task/orphan");
    sh(repo, "branch", "-q", "feature/x");
    const mergedWt = worktree(`task/${mergedTask.id}`);
    writeFileSync(join(mergedWt, "m.txt"), "m");
    sh(mergedWt, "add", "m.txt");
    sh(mergedWt, "commit", "-q", "-m", "m");
    sh(repo, "worktree", "remove", mergedWt);
    sh(repo, "merge", "-q", "--ff-only", `task/${mergedTask.id}`);
    store.setStatus("human:a", mergedTask.id, "done");
    sh(repo, "branch", "-q", "task/unmerged");
    sh(repo, "commit", "-q", "--allow-empty", "-m", "ahead");
    const items = planSweep(store, project);
    const byName = Object.fromEntries(items.map((i) => [i.name, i]));
    expect(byName[doneWt]).toMatchObject({ kind: "worktree", task_id: done.id, reason: "task cancelled" });
    expect(byName[doneWt]!.size).toBeGreaterThanOrEqual(2048);
    expect(byName[goneWt]).toMatchObject({ kind: "worktree", task_id: "gone", reason: "task no longer exists" });
    expect(byName[staleWt]).toMatchObject({ kind: "stale", task_id: "stale" });
    expect(byName["task/stale"]).toMatchObject({ kind: "branch", reason: "task no longer exists" });
    expect(byName["task/orphan"]).toMatchObject({ kind: "branch", reason: "task no longer exists" });
    expect(byName["task/unmerged"]).toMatchObject({ kind: "branch", reason: "task no longer exists" });
    expect(byName[`task/${mergedTask.id}`]).toMatchObject({ kind: "branch", reason: "merged into master" });
    expect(items.map((i) => i.name)).not.toContain(liveWt);
    expect(items.map((i) => i.name)).not.toContain(busyWt);
    expect(items.map((i) => i.name)).not.toContain("feature/x");
    expect(items.map((i) => i.name)).not.toContain(`task/${live.id}`);

    const r = runSweep(store, project, cfg, "human:a");
    expect(r.errors).toEqual([]);
    expect(r.patches).toHaveLength(1);
    expect(r.summary).toBe("removed 9 items, saved 1 patch");
    expect(branches(repo)).toEqual(["feature/x", "master", `task/${busy.id}`, `task/${live.id}`].sort());
    expect(existsSync(liveWt)).toBe(true);
    expect(existsSync(busyWt)).toBe(true);
    expect(existsSync(doneWt)).toBe(false);
    expect(existsSync(goneWt)).toBe(false);
    expect(listWorktrees(repo).some((w) => w.prunable)).toBe(false);
    expect(store.events(done.id).map((e) => e.body)).toContainEqual(expect.stringMatching(/^cleaned up worktree/));
    const log = store.gitEvents(project.id)[0]!;
    expect(log).toMatchObject({ action: "cleanup", actor: "human:a", ok: true });
    expect(log.body.split("\n")[0]).toBe(r.summary);
    expect(planSweep(store, project)).toEqual([]);
    expect(runSweep(store, project, cfg).summary).toBe("nothing to clean up");
  });

  it("ignores projects that are not git repositories", () => {
    const store = new Store(":memory:");
    const p = store.addProject("plain", mkdtempSync(join(tmpdir(), "tt-plain-")));
    expect(planSweep(store, p)).toEqual([]);
  });
});

describe("Cleaner", () => {
  it("cleans up a finished task once its session has exited, however it was finished", () => {
    const { repo, store, cfg, worktree } = setup();
    const cleaner = new Cleaner(store, cfg);
    const t = store.create("human:a", { title: "x" });
    const wt = worktree(`task/${t.id}`);
    const s = store.createSession(t.id, wt);
    store.addArtifact("agent:1", t.id, "https://github.com/o/r/pull/3");
    store.setStatus("human:a", t.id, "done");
    expect(store.events(t.id).at(-1)!.kind).toBe("manual_done");
    expect(cleaner.tick()).toEqual([]);
    expect(existsSync(wt)).toBe(true);
    store.setSessionStatus(s.id, "exited", 0, "completed");
    expect(cleaner.tick()).toEqual([t.id]);
    expect(existsSync(wt)).toBe(false);
    expect(branches(repo)).toEqual(["master"]);
    expect(cleaner.tick()).toEqual([]);
  });

  it("handles cancelled tasks and skips tasks that were reopened", () => {
    const { repo, store, cfg, worktree } = setup();
    const cleaner = new Cleaner(store, cfg);
    const cancelled = store.create("human:a", { title: "c" });
    const reopened = store.create("human:a", { title: "r" });
    worktree(`task/${cancelled.id}`);
    worktree(`task/${reopened.id}`);
    store.setStatus("agent:1", cancelled.id, "cancelled", "not needed");
    store.setStatus("agent:1", reopened.id, "done");
    store.setStatus("human:a", reopened.id, "in_progress");
    expect(cleaner.tick()).toEqual([cancelled.id]);
    expect(branches(repo)).toEqual(["master", `task/${reopened.id}`]);
  });

  it("fast-forwards the main checkout after a merged PR, or says why it was skipped", () => {
    const { dir, repo, remote, store, cfg, worktree } = setup();
    const cleaner = new Cleaner(store, cfg);
    const url = "https://github.com/o/r/pull/5";
    const merged = (title: string) => {
      const t = store.create("human:a", { title });
      worktree(`task/${t.id}`);
      store.addArtifact("agent:1", t.id, url);
      store.recordMerge("human:a", t.id, { outcome: "merged", auto: false, reason: null, url });
      store.setStatus("human:a", t.id, "done");
      return t.id;
    };
    const other = join(dir, "other");
    sh(dir, "clone", "-q", remote, other);
    sh(other, "commit", "-q", "--allow-empty", "-m", "merged upstream");
    sh(other, "push", "-q", "origin", "master");
    const upstream = sh(other, "rev-parse", "HEAD");

    const dirty = merged("dirty");
    writeFileSync(join(repo, "a.txt"), "local edit");
    cleaner.tick();
    expect(store.events(dirty).at(-1)!.body).toBe("master not updated: main checkout has uncommitted changes");
    expect(sh(repo, "rev-parse", "HEAD")).not.toBe(upstream);
    writeFileSync(join(repo, "a.txt"), "1");

    const clean = merged("clean");
    expect(cleaner.tick()).toEqual([clean]);
    expect(sh(repo, "rev-parse", "HEAD")).toBe(upstream);
    expect(store.events(clean).at(-1)!.body).toMatch(/^fast-forwarded master [0-9a-f]+\.\.[0-9a-f]+$/);

    const current = merged("current");
    cleaner.tick();
    expect(store.events(current).at(-1)!.body).toMatch(/^master already up to date at /);

    const unmerged = store.create("human:a", { title: "no pr" });
    worktree(`task/${unmerged.id}`);
    store.setStatus("human:a", unmerged.id, "cancelled");
    cleaner.tick();
    expect(store.events(unmerged.id).map((e) => e.body)).not.toContainEqual(expect.stringMatching(/master/));
  });

  it("sweeps every project and logs a summary", () => {
    const { store, cfg, project, worktree } = setup();
    const wt = worktree("task/nobody");
    const [r] = new Cleaner(store, cfg).sweepAll();
    expect(r!.removed).toEqual([`worktree ${wt}`, "branch task/nobody"]);
    expect(store.gitEvents(project.id)[0]!.body).toMatch(/^removed 2 items/);
  });
});
