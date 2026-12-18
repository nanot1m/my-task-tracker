import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { MAX_DEPTH, Store, StoreError } from "../src/store.js";

const human = "human:alice";
const agent = "agent:s1";

describe("Store", () => {
  it("starts new tasks in backlog unless created ready", () => {
    const s = new Store(":memory:");
    expect(s.create(human, { title: "later" }).status).toBe("backlog");
    expect(s.create(human, { title: "now", status: "todo" }).status).toBe("todo");
    expect(() => s.create(human, { title: "bad", status: "done" as never })).toThrow(/backlog or todo/);
    expect(s.list({ status: "backlog" }).map((t) => t.title)).toEqual(["later"]);
    expect(s.list({ status: "todo" }).map((t) => t.title)).toEqual(["now"]);
  });

  it("answers and poll results return unassigned tasks to backlog", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x", status: "todo" });
    s.needsHuman(agent, t.id, "which?");
    expect(s.answer(human, t.id, "this").status).toBe("backlog");
    const owned = s.create(human, { title: "y" });
    s.claim(agent, owned.id);
    s.needsHuman(agent, owned.id, "which?");
    expect(s.answer(human, owned.id, "this").status).toBe("in_progress");
    const pr = s.create(human, { title: "z" });
    expect(s.addArtifact(agent, pr.id, "https://github.com/o/r/pull/1").status).toBe("in_review");
  });

  it("moves unassigned todo tasks to backlog once when upgrading", () => {
    const path = join(mkdtempSync(join(tmpdir(), "tt-store-")), "t.db");
    const seed = new Store(path);
    const idle = seed.create(human, { title: "idle", status: "todo" });
    const owned = seed.create(human, { title: "owned", status: "todo", assignee: human });
    const running = seed.create(human, { title: "running", status: "todo" });
    seed.claim(agent, running.id);
    const done = seed.create(human, { title: "done", status: "todo" });
    seed.setStatus(human, done.id, "done");
    seed.close();
    const db = new DatabaseSync(path);
    db.exec("DELETE FROM migrations WHERE name = 'backlog'");
    db.close();

    const upgraded = new Store(path);
    expect(upgraded.get(idle.id).status).toBe("backlog");
    expect(upgraded.events(idle.id).map((e) => e.kind)).toEqual(["created", "status"]);
    expect(upgraded.get(owned.id)).toMatchObject({ status: "todo", assignee: human });
    expect(upgraded.get(running.id)).toMatchObject({ status: "in_progress", assignee: agent });
    expect(upgraded.get(done.id).status).toBe("done");
    upgraded.setStatus(human, idle.id, "todo");
    upgraded.close();

    const again = new Store(path);
    expect(again.get(idle.id).status).toBe("todo");
    again.close();
  });

  it("records the backlog migration on a fresh install", () => {
    const path = join(mkdtempSync(join(tmpdir(), "tt-store-")), "t.db");
    new Store(path).close();
    const db = new DatabaseSync(path);
    expect(db.prepare("SELECT name FROM migrations").all()).toEqual([{ name: "backlog" }]);
    db.close();
    const s = new Store(path);
    const t = s.create(human, { title: "x", status: "todo" });
    s.close();
    expect(new Store(path).get(t.id).status).toBe("todo");
  });

  it("creates tasks with creator and parent", () => {
    const s = new Store(":memory:");
    const goal = s.create(human, { title: "Ship board" });
    const sub = s.create(agent, { title: "Add card component", parent_id: goal.id });
    expect(goal.created_by).toBe(human);
    expect(sub.created_by).toBe(agent);
    expect(sub.parent_id).toBe(goal.id);
    expect(sub.depth).toBe(1);
    expect(s.tree()[0]?.children.map((c) => c.id)).toEqual([sub.id]);
  });

  it("enforces max depth", () => {
    const s = new Store(":memory:");
    let parent = s.create(human, { title: "root" }).id;
    for (let i = 0; i < MAX_DEPTH; i++) parent = s.create(agent, { title: `d${i + 1}`, parent_id: parent }).id;
    expect(() => s.create(agent, { title: "too deep", parent_id: parent })).toThrow(StoreError);
  });

  it("claim, update, done", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x" });
    expect(s.claim(agent, t.id)).toMatchObject({ assignee: agent, status: "in_progress" });
    expect(() => s.claim("agent:s2", t.id)).toThrow(/already assigned/);
    expect(s.update(agent, t.id, "halfway").last_update).toBe("halfway");
    expect(s.setStatus(agent, t.id, "done").status).toBe("done");
    expect(() => s.claim(agent, t.id)).toThrow(/is done/);
    expect(s.events(t.id).map((e) => e.kind)).toEqual(["created", "claimed", "update", "status"]);
  });

  it("release only by assignee", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x" });
    s.claim(agent, t.id);
    expect(() => s.release(human, t.id)).toThrow(/not assigned/);
    expect(s.release(agent, t.id)).toMatchObject({ assignee: null, status: "backlog" });
  });

  it("unassign clears the holder and reopens in-progress work", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x" });
    s.claim(agent, t.id);
    expect(s.unassign(human, t.id)).toMatchObject({ assignee: null, status: "backlog" });
    expect(s.events(t.id).at(-1)).toMatchObject({ kind: "released", body: `unassigned ${agent}` });
    expect(s.unassign(human, t.id).assignee).toBeNull();
  });

  it("ask_human blocks and shows in inbox", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x" });
    s.claim(agent, t.id);
    s.needsHuman(agent, t.id, "which DB?");
    expect(s.get(t.id).status).toBe("blocked");
    expect(s.openQuestions().map((q) => q.body)).toEqual(["which DB?"]);
    s.setStatus(human, t.id, "in_progress", "use sqlite");
    expect(s.openQuestions()).toEqual([]);
  });

  it("polls block the task and close with the voted options", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x" });
    s.claim(agent, t.id);
    expect(() => s.createPoll(agent, t.id, "which db?", ["sqlite"])).toThrow(/at least 2/);
    const p = s.createPoll(agent, t.id, "which db?", ["sqlite", "postgres", "mysql"]);
    expect(s.get(t.id)).toMatchObject({ status: "blocked", last_update: "which db?" });
    expect(s.board().find((b) => b.id === t.id)?.poll?.id).toBe(p.id);
    expect(() => s.createPoll(agent, t.id, "again?", ["a", "b"])).toThrow(/already has an open poll/);
    expect(() => s.closePoll(human, p.id)).toThrow(/no votes/);
    expect(() => s.vote(human, p.id, [0, 1])).toThrow(/single choice/);
    expect(() => s.vote(human, p.id, [7])).toThrow(/invalid/);
    s.vote(human, p.id, [1]);
    s.vote("human:b", p.id, [0]);
    expect(s.vote("human:b", p.id, [1]).votes).toEqual([{ voter: human, option: 1 }, { voter: "human:b", option: 1 }]);
    const closed = s.closePoll(human, p.id);
    expect(closed).toMatchObject({ status: "closed", result: "postgres" });
    expect(s.get(t.id)).toMatchObject({ status: "in_progress", last_update: "postgres" });
    expect(s.events(t.id).at(-1)).toMatchObject({ kind: "answer", body: `poll ${p.id}: postgres` });
    expect(() => s.vote(human, p.id, [0])).toThrow(/closed/);
    expect(s.polls(t.id)).toHaveLength(1);

    const m = s.createPoll(agent, t.id, "which features?", ["a", "b", "c"], true);
    s.vote(human, m.id, [2, 0]);
    s.vote("human:b", m.id, [2]);
    expect(s.closePoll(human, m.id).result).toBe("c, a");
  });

  it("a pull request artifact moves the task to review and human messages are logged", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x" });
    s.claim(agent, t.id);
    s.addArtifact(agent, t.id, "https://github.com/o/r/compare/x", "branch");
    expect(s.get(t.id).status).toBe("in_progress");
    expect(s.pullRequest(t.id)).toBeNull();
    expect(s.addArtifact(agent, t.id, "https://github.com/o/r/pull/12", "PR")).toMatchObject({ status: "in_review", last_update: "PR opened: https://github.com/o/r/pull/12" });
    expect(s.pullRequest(t.id)).toBe("https://github.com/o/r/pull/12");
    s.message(human, t.id, "please rebase");
    expect(s.get(t.id).status).toBe("in_review");
    expect(s.events(t.id).at(-1)).toMatchObject({ kind: "message", actor: human, body: "please rebase" });
    expect(() => s.message(human, t.id, "  ")).toThrow(/required/);
  });

  it("artifacts are logged", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x" });
    s.addArtifact(agent, t.id, "https://github.com/o/r/pull/1", "PR");
    expect(s.events(t.id).find((e) => e.kind === "artifact")).toMatchObject({ kind: "artifact", body: "PR https://github.com/o/r/pull/1" });
  });

  it("rejects empty title and unknown ids", () => {
    const s = new Store(":memory:");
    expect(() => s.create(human, { title: "  " })).toThrow(/title/);
    expect(() => s.get("nope")).toThrow(/not found/);
  });
});

describe("parent moves", () => {
  it("moves unfinished unassigned children along between Backlog and Todo and leaves the rest alone", () => {
    const s = new Store(":memory:");
    const goal = s.create(human, { title: "goal" });
    const child = (title: string, over: object = {}) => s.create(human, { title, parent_id: goal.id, ...over });
    const open = child("open");
    const held = child("held", { assignee: "human:tim" });
    const taken = child("taken", { assignee: agent });
    const running = child("running");
    s.claim(agent, running.id);
    const review = child("review");
    s.addArtifact(agent, review.id, "https://github.com/o/r/pull/1");
    const done = child("done");
    s.setStatus(human, done.id, "done");
    const cancelled = child("cancelled");
    s.setStatus(human, cancelled.id, "cancelled");
    const already = child("already", { status: "todo" });

    const ready = s.setStatus(human, goal.id, "todo");
    expect(ready.status).toBe("todo");
    expect(ready.moved).toEqual([open.id, taken.id]);
    const statuses = () => Object.fromEntries(s.list({ parent_id: goal.id }).map((c) => [c.title, c.status]));
    expect(statuses()).toEqual({ open: "todo", held: "backlog", taken: "todo", running: "in_progress", review: "in_review", done: "done", cancelled: "cancelled", already: "todo" });
    expect(s.events(open.id).filter((e) => e.kind === "status").map((e) => e.body)).toEqual([`todo: with parent #${goal.id}`]);
    expect(s.get(open.id).last_update).toBe(`with parent #${goal.id}`);

    const back = s.move(human, goal.id, { status: "backlog" });
    expect(back.moved?.sort()).toEqual([open.id, taken.id, already.id].sort());
    expect(statuses()).toMatchObject({ open: "backlog", taken: "backlog", already: "backlog", held: "backlog" });
    expect(s.events(open.id).filter((e) => e.kind === "status")).toHaveLength(2);

    expect(s.setStatus(human, goal.id, "todo", undefined, undefined, false).moved).toBeUndefined();
    expect(statuses()).toMatchObject({ open: "backlog", already: "backlog" });
    expect(s.move(human, goal.id, { before: null }).moved).toBeUndefined();
  });

  it("cascades through nested parents and only along Backlog and Todo", () => {
    const s = new Store(":memory:");
    const goal = s.create(human, { title: "goal" });
    const mid = s.create(human, { title: "mid", parent_id: goal.id });
    const leaf = s.create(human, { title: "leaf", parent_id: mid.id });
    const parkedMid = s.create(human, { title: "parked mid", parent_id: goal.id, status: "todo" });
    const parkedLeaf = s.create(human, { title: "parked leaf", parent_id: parkedMid.id });
    expect(s.setStatus(human, goal.id, "todo").moved).toEqual([mid.id, leaf.id]);
    expect([mid, leaf, parkedMid, parkedLeaf].map((t) => s.get(t.id).status)).toEqual(["todo", "todo", "todo", "backlog"]);
    expect(s.setStatus(human, goal.id, "cancelled").moved).toBeUndefined();
    expect(s.get(mid.id).status).toBe("todo");
    expect(s.setStatus(human, mid.id, "backlog").moved).toEqual([leaf.id]);
    expect(s.setStatus(human, leaf.id, "done").moved).toBeUndefined();
  });
});

describe("board", () => {
  it("answer unblocks and returns to the assignee", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x" });
    expect(() => s.answer(human, t.id, "nope")).toThrow(/not blocked/);
    s.claim(agent, t.id);
    s.needsHuman(agent, t.id, "which DB?");
    expect(s.answer(human, t.id, "sqlite")).toMatchObject({ status: "in_progress", last_update: "sqlite" });
    expect(s.events(t.id).at(-1)).toMatchObject({ kind: "answer", body: "sqlite" });
  });

  it("board joins artifacts and the latest open question", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x" });
    s.addArtifact(agent, t.id, "https://a/1", "PR");
    s.addArtifact(agent, t.id, "https://a/2");
    s.needsHuman(agent, t.id, "first?");
    s.answer(human, t.id, "yes");
    s.needsHuman(agent, t.id, "second?");
    const [b] = s.board();
    expect(b?.artifacts).toMatchObject([{ label: "PR", url: "https://a/1", pr: null, actor: agent }, { label: null, url: "https://a/2", pr: null }]);
    expect(b?.question).toBe("second?");
  });

  it("add_artifact ignores repeated urls and keeps the latest label", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x" });
    s.addArtifact(agent, t.id, "https://github.com/o/r/pull/7", "PR #7");
    s.addArtifact(agent, t.id, "https://github.com/o/r/pull/7/", "PR #7");
    s.addArtifact(agent, t.id, "https://GitHub.com/o/r/pull/7");
    expect(s.events(t.id).filter((e) => e.kind === "artifact")).toHaveLength(1);
    s.setStatus(agent, t.id, "in_progress");
    s.addArtifact(agent, t.id, "https://github.com/o/r/pull/7", "Fix PR");
    expect(s.get(t.id).status).toBe("in_progress");
    expect(s.board()[0]?.artifacts).toMatchObject([{ label: "Fix PR", url: "https://github.com/o/r/pull/7", pr: null }]);
  });

  it("dataVersion changes on writes from another connection", () => {
    const path = `/tmp/tt-test-${process.pid}.db`;
    const a = new Store(path);
    const b = new Store(path);
    const v = a.dataVersion();
    b.create(human, { title: "x" });
    expect(a.dataVersion()).not.toBe(v);
    a.close(); b.close();
  });
});

describe("sessions", () => {
  it("tracks sessions and surfaces the latest on the board", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x" });
    const a = s.createSession(t.id, "/tmp");
    s.setSessionPid(a.id, 123);
    expect(s.activeSessions().map((x) => x.id)).toEqual([a.id]);
    expect(s.board()[0]?.session?.id).toBe(a.id);
    s.setSessionStatus(a.id, "exited", 0);
    expect(s.activeSessions()).toEqual([]);
    expect(s.board()[0]?.session).toMatchObject({ id: a.id, status: "exited", exit_code: 0 });
    const b = s.createSession(t.id, "/tmp");
    expect(s.board()[0]?.session?.id).toBe(b.id);
  });

  it("records the spawning session and exposes the graph", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x" });
    const child = s.create(agent, { title: "y", parent_id: t.id });
    const root = s.createSession(t.id, "/tmp");
    const spawned = s.createSession(child.id, "/tmp", { parentId: root.id });
    expect(spawned.parent_id).toBe(root.id);
    expect(root.parent_id).toBeNull();
    expect(() => s.createSession(child.id, "/tmp", { parentId: "nope" })).toThrow(/session nope not found/);
    s.setSessionStatus(spawned.id, "exited", 0);
    const g = s.agentGraph();
    expect(g.nodes.map((n) => n.id)).toEqual([root.id, spawned.id]);
    expect(g.nodes[1]).toMatchObject({ task_id: child.id, status: "exited", parent_id: root.id });
    expect(g.nodes[1]?.ended_at).not.toBeNull();
    expect(g.edges).toEqual([{ from: root.id, to: spawned.id }]);
    expect(s.findSession("nope")).toBeNull();
  });

  it("rootOf walks to the goal", () => {
    const s = new Store(":memory:");
    const g = s.create(human, { title: "g" });
    const c = s.create(agent, { title: "c", parent_id: g.id });
    const gc = s.create(agent, { title: "gc", parent_id: c.id });
    expect(s.rootOf(gc.id)).toBe(g.id);
    expect(s.rootOf(g.id)).toBe(g.id);
  });
});

describe("delete", () => {
  it("removes the subtree with its history and refuses while a session runs", () => {
    const s = new Store(":memory:");
    const root = s.create(human, { title: "root" });
    const child = s.create(human, { title: "child", parent_id: root.id });
    const grandchild = s.create(human, { title: "grandchild", parent_id: child.id });
    const other = s.create(human, { title: "other", depends_on: [root.id] });
    const poll = s.createPoll(agent, child.id, "which?", ["a", "b"]);
    s.vote(human, poll.id, [0]);
    const session = s.createSession(grandchild.id, "/tmp");
    expect(() => s.delete(human, root.id)).toThrow(/running session/);
    expect(s.get(root.id)).toBeTruthy();
    s.setSessionStatus(session.id, "exited", 0, "completed");
    expect(s.delete(human, root.id).deleted.sort()).toEqual([root.id, child.id, grandchild.id].sort());
    for (const id of [root.id, child.id, grandchild.id]) expect(() => s.get(id)).toThrow(StoreError);
    expect(s.findSession(session.id)).toBeNull();
    expect(() => s.getPoll(poll.id)).toThrow(StoreError);
    expect(s.unmetDependencies(other.id)).toEqual([]);
    expect(() => s.delete(human, root.id)).toThrow(/not found/);
  });
});

describe("projects", () => {
  it("root tasks take the only project, inherit from parent, and require one when ambiguous", () => {
    const s = new Store(":memory:");
    expect(s.create(human, { title: "legacy" }).project_id).toBeNull();
    const a = s.addProject("a", "/tmp/a/");
    expect(a.path).toBe("/tmp/a");
    const t = s.create(human, { title: "x" });
    expect(t.project_id).toBe(a.id);
    const b = s.addProject("b", "/tmp/b");
    expect(() => s.create(human, { title: "y" })).toThrow(/project is required/);
    const y = s.create(human, { title: "y", project: "b" });
    expect(y.project_id).toBe(b.id);
    expect(s.create(agent, { title: "sub", parent_id: y.id }).project_id).toBe(b.id);
    expect(s.list({ project_id: b.id }).map((x) => x.title)).toEqual(["y", "sub"]);
    expect(() => s.addProject("a", "/tmp/c")).toThrow(/exists/);
    expect(() => s.addProject("c", "rel")).toThrow(/absolute/);
    expect(() => s.resolveProject("nope")).toThrow(/known: a, b/);
  });
});

describe("canvas", () => {
  it("returns an empty document when none is stored", () => {
    const s = new Store(":memory:");
    const p = s.addProject("app", "/tmp/app");
    expect(s.getCanvas(p.id)).toEqual({ project_id: p.id, document: {}, updated_at: null });
    expect(() => s.getCanvas("nope")).toThrow(/not found/);
  });

  it("put replaces the whole document", () => {
    const s = new Store(":memory:");
    const p = s.addProject("app", "/tmp/app");
    const first = s.putCanvas(p.id, { nodes: [{ id: "a" }], edges: [] });
    expect(first.document).toEqual({ nodes: [{ id: "a" }], edges: [] });
    expect(first.updated_at).toBeTruthy();
    const second = s.putCanvas(p.id, { nodes: [] });
    expect(second.document).toEqual({ nodes: [] });
    expect(s.getCanvas(p.id).document).toEqual({ nodes: [] });
    expect(() => s.putCanvas(p.id, [] as never)).toThrow(StoreError);
  });

  it("logs git actions per project", () => {
    const s = new Store(":memory:");
    const p = s.addProject("p", "/tmp/p");
    s.logGitAction(p.id, human, "pull", "Already up to date.", true);
    s.logGitAction(p.id, human, "pull", "pull refused", false);
    expect(s.gitEvents(p.id).map((e) => [e.action, e.ok])).toEqual([["pull", false], ["pull", true]]);
    expect(() => s.logGitAction("nope", human, "fetch", "", true)).toThrow(StoreError);
  });

  it("picks up a Todo task atomically and only once", () => {
    const s = new Store(":memory:");
    expect(s.pickup(s.create("human:a", { title: "parked" }).id)).toBe(false);
    const t = s.create("human:a", { title: "x", status: "todo" });
    expect(s.pickup(t.id)).toBe(true);
    expect(s.get(t.id).status).toBe("in_progress");
    expect(s.scheduling(t.id)?.attempted).toBe(true);
    expect(s.pickup(t.id)).toBe(false);
    const owned = s.create("human:a", { title: "y", status: "todo" });
    s.claim("human:b", owned.id);
    expect(s.pickup(owned.id)).toBe(false);
    const blocked = s.create("human:a", { title: "z", depends_on: [t.id], status: "todo" });
    expect(s.pickup(blocked.id)).toBe(false);
  });
});

describe("ordering", () => {
  it("lists columns by position with new tasks at the bottom", () => {
    const s = new Store(":memory:");
    const a = s.create(human, { title: "a", status: "todo" });
    const b = s.create(human, { title: "b", status: "todo" });
    const c = s.create(human, { title: "c", status: "todo" });
    expect(s.list({ status: "todo" }).map((t) => t.id)).toEqual([a.id, b.id, c.id]);
    s.move(human, c.id, { before: a.id });
    expect(s.list({ status: "todo" }).map((t) => t.id)).toEqual([c.id, a.id, b.id]);
    s.move(human, c.id, { before: null });
    expect(s.list({ status: "todo" }).map((t) => t.id)).toEqual([a.id, b.id, c.id]);
    s.move(human, a.id, { before: c.id });
    expect(s.list({ status: "todo" }).map((t) => t.id)).toEqual([b.id, a.id, c.id]);
    expect(s.events(a.id).map((e) => e.kind)).toEqual(["created"]);
    expect(() => s.move(human, a.id, { before: "nope" })).toThrow(/not in todo/);
  });

  it("drops into another column at a position or at the bottom", () => {
    const s = new Store(":memory:");
    const x = s.create(human, { title: "x", status: "todo" });
    const y = s.create(human, { title: "y", status: "todo" });
    const z = s.create(human, { title: "z" });
    s.move(human, z.id, { status: "todo", before: y.id });
    expect(s.list({ status: "todo" }).map((t) => t.id)).toEqual([x.id, z.id, y.id]);
    expect(s.events(z.id).map((e) => e.kind)).toEqual(["created", "status"]);
    s.setStatus(human, x.id, "backlog");
    const w = s.create(human, { title: "w" });
    expect(s.list({ status: "backlog" }).map((t) => t.id)).toEqual([x.id, w.id]);
    s.move(human, w.id, { status: "backlog", before: x.id });
    expect(s.list({ status: "backlog" }).map((t) => t.id)).toEqual([w.id, x.id]);
    s.claim(agent, w.id);
    s.release(agent, w.id);
    expect(s.list({ status: "backlog" }).map((t) => t.id)).toEqual([x.id, w.id]);
  });

  it("renumbers a column when fractional gaps run out", () => {
    const s = new Store(":memory:");
    const a = s.create(human, { title: "a", status: "todo" });
    const b = s.create(human, { title: "b", status: "todo" });
    const ids = Array.from({ length: 40 }, (_, i) => s.create(human, { title: `t${i}`, status: "todo" }).id);
    for (const id of ids) s.move(human, id, { before: b.id });
    expect(s.list({ status: "todo" }).map((t) => t.id)).toEqual([a.id, ...ids, b.id]);
    const positions = s.list({ status: "todo" }).map((t) => t.position);
    expect(positions.every((p, i) => i === 0 || p > positions[i - 1]!)).toBe(true);
  });

  it("assigns positions by creation order when upgrading", () => {
    const path = join(mkdtempSync(join(tmpdir(), "tt-store-")), "t.db");
    const seed = new Store(path);
    const first = seed.create(human, { title: "first", status: "todo" });
    const second = seed.create(human, { title: "second", status: "todo" });
    seed.close();
    const db = new DatabaseSync(path);
    db.exec("DROP TRIGGER move_to_column_bottom; ALTER TABLE tasks DROP COLUMN position");
    db.close();
    const upgraded = new Store(path);
    expect(upgraded.list({ status: "todo" }).map((t) => [t.id, t.position])).toEqual([[first.id, 1], [second.id, 2]]);
    upgraded.close();
  });
});
