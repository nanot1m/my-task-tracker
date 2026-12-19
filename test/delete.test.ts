import { mkdtempSync, writeFileSync, chmodSync, existsSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Store } from "../src/store.js";
import { SessionManager } from "../src/sessions/index.js";
import { deleteTask } from "../src/delete.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "a@x", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "a@x" } }).toString().trim();
const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  expect(cond()).toBe(true);
};

const repo = (dir: string) => {
  const path = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "master", path]);
  writeFileSync(join(path, "a.txt"), "1");
  sh(path, "add", "a.txt");
  sh(path, "commit", "-q", "-m", "first");
  return path;
};

const setup = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "tt-del-")));
  const store = new Store(join(dir, "t.db"));
  const project = store.addProject("p", repo(dir));
  const bin = join(dir, "claude");
  writeFileSync(bin, "#!/bin/sh\nsleep 5\n");
  chmodSync(bin, 0o755);
  const worktreeDir = join(dir, "wt");
  const mgr = new SessionManager(store, { worktreeDir, fallbackCwd: dir, dbPath: join(dir, "t.db"), maxSessions: 3, maxPerGoal: 2, claudeBin: bin, extraArgs: [], codexBin: bin, codexArgs: [] }, () => {});
  return { dir, store, project, mgr, worktreeDir };
};

describe("deleteTask", () => {
  it("refuses while an agent runs on the task or a subtask, then deletes once stopped", async () => {
    const { store, project, mgr, worktreeDir } = setup();
    const goal = store.create("human:a", { title: "goal", project: project.id });
    const child = store.create("human:a", { title: "child", parent_id: goal.id });
    mgr.run("human:a", child.id);
    await until(() => store.activeSessions().length === 1);
    const session = store.activeSessions()[0]!;
    expect(() => deleteTask(store, "human:a", goal.id, worktreeDir)).toThrow(new RegExp(`running session \\(${session.id} on subtask ${child.id}\\); stop it first`));
    expect(() => deleteTask(store, "human:a", child.id, worktreeDir)).toThrow(new RegExp(`task ${child.id} has a running session \\(${session.id}\\); stop it first`));
    expect(store.get(goal.id)).toBeDefined();

    mgr.signal(session.id, "stop");
    await until(() => store.getSession(session.id).status === "exited");
    const result = deleteTask(store, "human:a", goal.id, worktreeDir);
    expect(result.deleted).toEqual([goal.id, child.id]);
    expect(() => store.get(child.id)).toThrow(/not found/);
    expect(store.findSession(session.id)).toBeNull();
  });

  it("cascades to the whole subtree and leaves other tasks and their dependencies intact", () => {
    const { store, project, worktreeDir } = setup();
    const goal = store.create("human:a", { title: "goal", project: project.id });
    const child = store.create("human:a", { title: "child", parent_id: goal.id });
    const grandchild = store.create("human:a", { title: "grandchild", parent_id: child.id });
    const other = store.create("human:a", { title: "other", project: project.id, depends_on: [grandchild.id] });
    store.createPoll("agent:x", child.id, "q?", ["a", "b"]);
    store.needsHuman("agent:x", grandchild.id, "why?");
    expect(store.ready(other.id)).toBe(false);

    const result = deleteTask(store, "human:b", goal.id, worktreeDir);
    expect(result.deleted.sort()).toEqual([goal.id, child.id, grandchild.id].sort());
    for (const id of [goal.id, child.id, grandchild.id]) expect(() => store.get(id)).toThrow(/not found/);
    expect(store.openPolls()).toEqual([]);
    expect(store.openQuestions()).toEqual([]);
    expect(store.get(other.id).title).toBe("other");
    expect(store.ready(other.id)).toBe(true);
    expect(store.list().map((t) => t.id)).toEqual([other.id]);

    const [log] = store.gitEvents(project.id);
    expect(log).toMatchObject({ actor: "human:b", action: "delete-task", ok: true });
    expect(log!.body).toContain(`deleted task ${goal.id} "goal"`);
    expect(log!.body).toContain(`with 2 subtasks: ${child.id}, ${grandchild.id}`);
  });

  it("removes the task worktree and local branch but leaves unrelated branches", async () => {
    const { store, project, mgr, worktreeDir } = setup();
    const task = store.create("human:a", { title: "work", project: project.id });
    mgr.run("human:a", task.id);
    await until(() => store.activeSessions().length === 1);
    const session = store.activeSessions()[0]!;
    const wt = join(worktreeDir, `p-${task.id}`);
    expect(existsSync(wt)).toBe(true);
    writeFileSync(join(wt, "dirty.txt"), "uncommitted");
    sh(project.path, "branch", "keep-me");
    mgr.signal(session.id, "stop");
    await until(() => store.getSession(session.id).status === "exited");

    const result = deleteTask(store, "human:a", task.id, worktreeDir);
    expect(result.cleanup).toEqual([`removed worktree ${wt}`, `deleted branch task/${task.id}`]);
    expect(existsSync(wt)).toBe(false);
    expect(sh(project.path, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").sort()).toEqual(["keep-me", "master"]);
    expect(store.gitEvents(project.id)[0]!.body).toContain(`deleted branch task/${task.id}`);
  });

  it("keeps a branch checked out in a worktree the tracker does not own", () => {
    const { dir, store, project, worktreeDir } = setup();
    const task = store.create("human:a", { title: "manual", project: project.id });
    const foreign = join(dir, "mine");
    sh(project.path, "worktree", "add", "-b", `task/${task.id}`, foreign);
    const result = deleteTask(store, "human:a", task.id, worktreeDir);
    expect(result.cleanup).toEqual([`kept worktree ${foreign} (outside ${worktreeDir})`, `kept branch task/${task.id} (checked out elsewhere)`]);
    expect(existsSync(foreign)).toBe(true);
    expect(() => store.get(task.id)).toThrow(/not found/);
  });
});
