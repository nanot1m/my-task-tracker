import { symlinkSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, chmodSync, readFileSync, existsSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Store, StoreError } from "../../src/store.js";
import { SessionManager } from "../../src/sessions/index.js";

vi.setConfig({ testTimeout: 30_000 });

Object.assign(process.env, { GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "a@x", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "a@x" });

const fakeClaude = (dir: string, body: string, name = "claude") => {
  const bin = join(dir, name);
  writeFileSync(bin, `#!/bin/sh\n${body}\n`);
  chmodSync(bin, 0o755);
  return bin;
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await wait(25);
  expect(cond()).toBe(true);
};

// Run starts the session on the next tick; wait for the record rather than a live process, which a fast fake may already have exited.
const started = async (mgr: SessionManager, store: Store, actor: string, id: string, opts?: Parameters<SessionManager["run"]>[2]) => {
  mgr.run(actor, id, opts);
  await until(() => store.sessionsForTask(id).length > 0);
  return store.sessionsForTask(id)[0];
};

const setup = (body: string, opts: Partial<{ maxSessions: number; maxPerGoal: number; maxResolvers: number }> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "tt-sess-"));
  const store = new Store(join(dir, "t.db"));
  let changes = 0;
  const cfg = {
    worktreeDir: join(dir, "wt"), fallbackCwd: tmpdir(), dbPath: join(dir, "t.db"), maxSessions: 3, maxPerGoal: 2,
    claudeBin: fakeClaude(dir, body), extraArgs: [], codexBin: fakeClaude(dir, body, "codex"), codexArgs: [], ...opts,
  };
  const mgr = new SessionManager(store, cfg, () => changes++);
  return { dir, store, mgr, cfg, changes: () => changes };
};

describe("SessionManager", () => {
  it("explains why Todo work has not been picked up and cancels pickup on a move to Backlog", async () => {
    const { store, mgr } = setup("sleep 5", { maxSessions: 1 });
    const ready = store.create("human:a", { title: "ready", status: "todo" });
    const held = store.create("human:a", { title: "held", status: "todo", assignee: "human:tim" });
    const later = store.create("human:a", { title: "later", status: "todo", depends_on: [ready.id] });
    const parked = store.create("human:a", { title: "parked" });
    expect(mgr.pickupReason(store.get(ready.id))).toBe("ready for automatic pickup");
    expect(mgr.pickupReason(store.get(held.id))).toBeNull();
    expect(mgr.pickupReason(store.get(later.id))).toBe(`waiting on #${ready.id}`);
    expect(mgr.pickupReason(store.get(parked.id))).toBeNull();

    const busy = store.create("human:a", { title: "busy" });
    await started(mgr, store, "human:a", busy.id);
    expect(mgr.pickupReason(store.get(ready.id))).toBe("waiting for a slot (1/1 running)");
    const queued = store.create("human:a", { title: "queued" });
    store.setStatus("human:a", queued.id, "in_progress");
    expect(mgr.waiting()).toEqual([queued.id, ready.id]);
    store.setStatus("human:a", queued.id, "backlog");
    store.setStatus("human:a", ready.id, "backlog");
    expect(mgr.waiting()).toEqual([]);
    expect(store.scheduling(queued.id)).toBeUndefined();
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
    expect(store.get(queued.id).status).toBe("backlog");
    expect(mgr.schedule()).toEqual([]);
    store.release("agent:x", store.claim("agent:x", busy.id).id);
    store.setStatus("agent:x", busy.id, "todo");
    expect(mgr.pickupReason(store.get(busy.id))).toBe("ran before · move to Todo again to retry");
    store.setStatus("human:a", busy.id, "todo");
    expect(mgr.pickupReason(store.get(busy.id))).toBe("ready for automatic pickup");
  });

  it("applies cap changes live without stopping running sessions", async () => {
    const { store, mgr } = setup("sleep 5", { maxSessions: 1, maxPerGoal: 1 });
    const goal = store.create("human:a", { title: "goal" });
    const first = store.create("human:a", { title: "first", parent_id: goal.id, status: "todo" });
    const second = store.create("human:a", { title: "second", parent_id: goal.id, status: "todo" });
    const other = store.create("human:a", { title: "other", status: "todo" });
    expect(mgr.limits()).toEqual({ max_sessions: 1, max_per_goal: 1, max_resolvers: 1 });
    expect(mgr.schedule().map((s) => s.task_id)).toEqual([first.id]);
    expect(mgr.pickupReason(store.get(other.id))).toBe("waiting for a slot (1/1 running)");

    expect(mgr.setLimits({ max_sessions: 3 })).toEqual({ max_sessions: 3, max_per_goal: 1, max_resolvers: 1 });
    expect(store.activeSessions().map((s) => s.task_id)).toEqual([first.id, other.id]);
    expect(mgr.pickupReason(store.get(second.id))).toBe("waiting for a slot (1/1 running under this parent task)");
    expect(mgr.slotReason(second.id)).toBe("waiting for a slot (1/1 running under this parent task)");

    expect(() => mgr.setLimits({ max_per_goal: 0 })).toThrow(/between 1 and 20/);
    expect(() => mgr.setLimits({ max_sessions: 21 })).toThrow(/between 1 and 20/);
    expect(() => mgr.setLimits({ max_sessions: "2.5" })).toThrow(/between 1 and 20/);
    mgr.setLimits({ max_per_goal: 2 });
    expect(store.activeSessions().map((s) => s.task_id)).toEqual([first.id, other.id, second.id]);

    mgr.setLimits({ max_sessions: 1 });
    expect(store.activeSessions()).toHaveLength(3);
    const late = store.create("human:a", { title: "late", status: "todo" });
    expect(mgr.schedule()).toEqual([]);
    expect(mgr.pickupReason(store.get(late.id))).toBe("waiting for a slot (3/1 running)");
    expect(() => mgr.launch(late.id)).toThrow(/max 1 concurrent/);

    const again = new SessionManager(store, { ...setup("true").cfg, dbPath: join(tmpdir(), "unused.db") }, () => {});
    expect(again.limits()).toEqual({ max_sessions: 1, max_per_goal: 2, max_resolvers: 1 });
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
  });

  it("launches, logs stdout, and marks exit", async () => {
    const { store, mgr, changes } = setup(`echo '{"type":"assistant","message":{"content":[{"type":"text","text":"hello"}]}}'; echo '{"type":"result","subtype":"success"}'; exit 0`);
    const t = store.create("human:a", { title: "x" });
    const s = mgr.launch(t.id);
    expect(s.status).toBe("running");
    await until(() => store.getSession(s.id).status === "exited");
    expect(store.getSession(s.id).exit_code).toBe(0);
    expect(mgr.log(s.id).lines).toEqual([{ kind: "text", text: "hello" }, { kind: "result", text: "finished: success" }]);
    expect(changes()).toBeGreaterThan(0);
    expect(store.events(t.id).map((e) => e.body)).toContain(`launched Claude Code session ${s.id}`);
  });

  it("passes actor and mcp config to the child", async () => {
    const { dir, store, mgr } = setup("true");
    const argsFile = join(dir, "args.txt");
    fakeClaude(dir, `printf '%s\\n' "$TT_ACTOR" "$@" > ${argsFile}`);
    const t = store.create("human:a", { title: "x" });
    const s = mgr.launch(t.id);
    await until(() => store.getSession(s.id).status === "exited");
    const out = readFileSync(argsFile, "utf8");
    expect(out).toContain(`agent:${s.id}`);
    expect(out).toContain("--strict-mcp-config");
    expect(out).toContain(`"TT_ACTOR":"agent:${s.id}"`);
    expect(out).toContain(`claim_task for ${t.id}`);
  });

  it("passes the project codex model only when configured", async () => {
    const { dir, store, mgr } = setup("true");
    const argsFile = join(dir, "args.txt");
    fakeClaude(dir, `printf '%s\\n' "$@" > ${argsFile}`, "codex");
    const p = store.addProject("p", tmpdir());
    const t = store.create("human:a", { title: "x", project: p.id });
    const s = mgr.launch(t.id, { agent: "codex" });
    await until(() => store.getSession(s.id).status === "exited");
    expect(readFileSync(argsFile, "utf8")).not.toContain("-m\n");
    store.setCodexModel(p.id, "gpt-5.1-codex");
    const s2 = mgr.launch(t.id, { agent: "codex" });
    await until(() => store.getSession(s2.id).status === "exited");
    expect(readFileSync(argsFile, "utf8")).toContain("-m\ngpt-5.1-codex\n");
    const override = mgr.launch(t.id, { agent: "codex", model: "gpt-5.5" });
    await until(() => store.getSession(override.id).status === "exited");
    expect(readFileSync(argsFile, "utf8")).toContain("-m\ngpt-5.5\n");
    expect(store.getSession(override.id).model).toBe("gpt-5.5");
  });

  it("passes an explicit Claude model and rejects invalid IDs before spawning", async () => {
    const { dir, store, mgr } = setup("true");
    const file = join(dir, "args.txt");
    fakeClaude(dir, `printf '%s\\n' "$@" > ${file}`);
    const t = store.create("human:a", { title: "x" });
    expect(() => mgr.launch(t.id, { model: "--bad" })).toThrow("invalid model");
    const session = mgr.launch(t.id, { model: "claude-opus-5-5" });
    await until(() => store.getSession(session.id).status === "exited");
    expect(readFileSync(file, "utf8")).toContain("--model\nclaude-opus-5-5\n");
  });

  it("posts the last error line when a session fails right after launch", async () => {
    const { store, mgr } = setup(`echo 'some noise' >&2; echo '{"type":"turn.failed","error":{"message":"The gpt-5.5 model is not supported"}}'; exit 1`);
    const t = store.create("human:a", { title: "x" });
    const s = mgr.launch(t.id, { agent: "codex" });
    await until(() => store.getSession(s.id).status === "exited");
    expect(store.get(t.id).last_update).toBe("Codex failed to start (exit 1): The gpt-5.5 model is not supported");
  });

  it("links a session to the agent session that launched it", async () => {
    const { store, mgr } = setup("true");
    const g = store.create("human:a", { title: "g" });
    const c = store.create("human:a", { title: "c", parent_id: g.id });
    const parent = mgr.launch(g.id);
    const child = mgr.launch(c.id, { parent: parent.id });
    expect(child.parent_id).toBe(parent.id);
    expect(store.events(c.id).map((e) => e.body)).toContain(`launched Claude Code session ${child.id} from agent session ${parent.id}`);
    await until(() => store.activeSessions().length === 0);
  });

  it("launches codex with the same task prompt and MCP server", async () => {
    const { dir, store, mgr } = setup("true");
    const argsFile = join(dir, "args.txt");
    fakeClaude(dir, `printf '%s\n' "$@" > ${argsFile}; echo '{"type":"item.completed","item":{"type":"agent_message","text":"hi"}}'; echo '{"type":"item.completed","item":{"type":"mcp_tool_call","server":"tasks","tool":"claim_task","arguments":{"id":"1"}}}'; echo '{"type":"turn.completed","usage":{}}'`, "codex");
    const t = store.create("human:a", { title: "x" });
    const s = mgr.launch(t.id, { agent: "codex" });
    expect(s.agent).toBe("codex");
    await until(() => store.getSession(s.id).status === "exited");
    const out = readFileSync(argsFile, "utf8");
    expect(out.split("\n").slice(0, 2)).toEqual(["exec", "--json"]);
    expect(out).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(out).toContain(`mcp_servers.tasks.env={TT_ACTOR="agent:${s.id}",TT_DB=`);
    expect(out).toContain(`claim_task for ${t.id}`);
    expect(out).not.toContain("--mcp-config");
    expect(mgr.log(s.id).lines).toEqual([{ kind: "text", text: "hi" }, { kind: "tool", text: 'claim_task {"id":"1"}' }, { kind: "result", text: "finished: success" }]);
    expect(store.events(t.id).map((e) => e.body)).toContain(`launched Codex session ${s.id}`);
    expect(store.getSession(mgr.launch(store.create("human:a", { title: "y" }).id).id).agent).toBe("claude");
  });

  it("notes an unfinished exit on the task", async () => {
    const { store, mgr } = setup(`exit 3`);
    const t = store.create("human:a", { title: "x" });
    const s = mgr.launch(t.id);
    store.claim(`agent:${s.id}`, t.id);
    await until(() => store.getSession(s.id).status === "exited");
    expect(store.get(t.id).last_update).toMatch(/exited with code 3/);
  });

  it("releases a task whose session was lost while the server was down so Run succeeds", async () => {
    const { store, cfg } = setup("sleep 5");
    const goal = store.create("human:a", { title: "goal" });
    const child = store.create("human:a", { title: "child", parent_id: goal.id });
    store.setStatus("human:a", child.id, "done");
    const leaf = store.create("human:a", { title: "leaf" });
    const goalSession = store.createSession(goal.id, "/tmp");
    store.claim(goalSession.actor, goal.id);
    const leafSession = store.createSession(leaf.id, "/tmp");
    store.claim(leafSession.actor, leaf.id);
    // Both sessions were already resumed after an earlier restart, so a second loss releases the task.
    for (const s of [goalSession, leafSession]) store.update("system", s.task_id, `resumed Claude Code as session ${s.id} after a server restart`);

    const mgr = new SessionManager(store, cfg, () => {});
    expect(store.getSession(goalSession.id)).toMatchObject({ status: "exited", exit_reason: "lost" });
    expect(store.get(goal.id)).toMatchObject({ assignee: null, status: "backlog", last_update: "agent session was lost while the server was down" });
    expect(store.get(leaf.id)).toMatchObject({ assignee: null, status: "backlog" });

    expect(mgr.run("human:a", goal.id)).toMatchObject({ id: goal.id });
    expect(mgr.run("human:a", leaf.id)).toMatchObject({ id: leaf.id, status: "in_progress", last_update: "starting agent" });
    await until(() => store.activeSessions().length === 2);

    const stale = store.create("human:a", { title: "stale goal", assignee: "agent:gone" });
    store.setStatus("human:a", store.create("human:a", { title: "stale child", parent_id: stale.id }).id, "done");
    expect(mgr.run("human:a", stale.id)).toMatchObject({ id: stale.id });
    const held = store.create("human:a", { title: "held goal", assignee: "human:tim" });
    store.create("human:a", { title: "held child", parent_id: held.id });
    expect(() => mgr.run("human:a", held.id)).toThrow(/assigned to human:tim/);
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
  });

  it("enforces caps and duplicate sessions", async () => {
    const { store, mgr } = setup(`sleep 5`, { maxSessions: 2, maxPerGoal: 1 });
    const g = store.create("human:a", { title: "g" });
    const c = store.create("human:a", { title: "c", parent_id: g.id });
    const other = store.create("human:a", { title: "o" });
    mgr.launch(g.id);
    expect(() => mgr.launch(g.id)).toThrow(/already has/);
    expect(() => mgr.launch(c.id)).toThrow(/per goal/);
    mgr.launch(other.id);
    const third = store.create("human:a", { title: "t" });
    expect(() => mgr.launch(third.id)).toThrow(/concurrent/);
    expect(mgr.stopAll()).toBe(2);
    await until(() => store.activeSessions().length === 0);
  });

  it("queues a Run that hits the cap, keeping its agent, and starts it when a session exits", async () => {
    const { store, mgr } = setup("sleep 5", { maxSessions: 1 });
    const busy = store.create("human:a", { title: "busy" });
    const first = store.create("human:a", { title: "first" });
    const second = store.create("human:a", { title: "second" });
    expect(mgr.run("human:a", busy.id)).toMatchObject({ id: busy.id, last_update: "starting agent" });
    await until(() => store.activeSessions().some((s) => s.task_id === busy.id));
    expect(mgr.run("human:a", first.id, { agent: "codex", model: "o4-mini" })).toMatchObject({ id: first.id, queued: true, status: "in_progress", slot: "waiting for a slot (1/1 running), position 1" });
    expect(mgr.run("human:a", second.id)).toMatchObject({ queued: true, slot: "waiting for a slot (1/1 running), position 2" });
    expect(store.get(first.id).last_update).toBe("queued, waiting for a slot (1/1 running), position 1");
    expect(store.scheduling(first.id)).toMatchObject({ attempted: false, options: { agent: "codex", model: "o4-mini" } });
    expect(mgr.waiting()).toEqual([first.id, second.id]);
    expect(mgr.queuedState(second.id)).toBe("waiting for a slot (1/1 running), position 2");
    expect(store.sessionsForTask(first.id)).toEqual([]);
    const held = store.create("human:a", { title: "held", assignee: "human:tim" });
    expect(() => mgr.run("human:a", held.id)).toThrow(/assigned to human:tim/);
    expect(() => mgr.run("human:a", busy.id)).toThrow(/already has a running session/);

    mgr.stopAll();
    await until(() => !store.activeSessions().length);
    expect(mgr.schedule().map((s) => s.task_id)).toEqual([first.id]);
    const started = store.sessionsForTask(first.id)[0]!;
    expect(started).toMatchObject({ agent: "codex", model: "o4-mini" });
    expect(store.get(first.id).last_update).toMatch(/launched Codex session/);
    expect(mgr.waiting()).toEqual([second.id]);
    expect(mgr.queuedState(second.id)).toBe("waiting for a slot (1/1 running), position 1");
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
  });

  describe("queued reason", () => {
    it("names an unmet dependency instead of a slot", () => {
      const { store, mgr } = setup("sleep 5", { maxSessions: 1 });
      const first = store.create("human:a", { title: "schema migration" });
      const second = store.create("human:a", { title: "second", depends_on: [first.id] });
      expect(store.events(second.id).at(-1)?.body).toBe(`runs after #${first.id}`);
      expect(mgr.run("human:a", second.id)).toMatchObject({ queued: true, slot: `waiting for ${first.id} schema migration` });
      expect(store.get(second.id).last_update).toBe(`queued, waiting for ${first.id} schema migration`);
      expect(store.events(second.id).at(-1)).toMatchObject({ actor: "system", body: `queued, waiting for ${first.id} schema migration` });
      expect(mgr.waiting()).toEqual([]);
      expect(mgr.queuedState(second.id)).toBe(`waiting for ${first.id} schema migration`);
      expect(mgr.cancelQueued("human:a", second.id)).toMatchObject({ status: "backlog" });
    });

    it("reports the concurrency cap with the queue position", async () => {
      const { store, mgr } = setup("sleep 5", { maxSessions: 1 });
      await started(mgr, store, "human:a", store.create("human:a", { title: "busy" }).id);
      const next = store.create("human:a", { title: "next" });
      expect(mgr.run("human:a", next.id)).toMatchObject({ queued: true, slot: "waiting for a slot (1/1 running), position 1" });
      expect(store.events(next.id).at(-1)).toMatchObject({ actor: "system", body: "queued, waiting for a slot (1/1 running), position 1" });
      mgr.stopAll();
      await until(() => !store.activeSessions().length);
    });

    it("reports a child held back by its parent", () => {
      const { store, mgr } = setup("sleep 5", { maxSessions: 1 });
      const goal = store.create("human:a", { title: "goal" });
      const child = store.create("human:a", { title: "child", parent_id: goal.id, status: "todo" });
      expect(store.enqueue("system", child.id, true, {})).toBe(true);
      expect(store.get(goal.id).status).toBe("backlog");
      expect(mgr.waiting()).toEqual([]);
      expect(mgr.queuedState(child.id)).toBe("waiting for parent");
    });

    it("falls back to a generic reason instead of null", () => {
      const { store, mgr } = setup("sleep 5", { maxSessions: 1 });
      const t = store.create("human:a", { title: "held" });
      store.enqueue("human:a", t.id, false, {});
      store.claim("agent:x", t.id);
      expect(mgr.waiting()).toEqual([]);
      expect(mgr.queuedState(t.id)).toBe("waiting for a slot");
      expect(mgr.queuedState(store.create("human:a", { title: "idle" }).id)).toBeNull();
    });
  });

  it("cancelling a queued launch removes it from the queue and returns the task to Backlog", async () => {
    const { store, mgr } = setup("sleep 5", { maxSessions: 1 });
    const busy = store.create("human:a", { title: "busy" });
    const queued = store.create("human:a", { title: "queued" });
    await started(mgr, store, "human:a", busy.id);
    mgr.run("human:a", queued.id);
    expect(mgr.waiting()).toEqual([queued.id]);
    expect(() => mgr.cancelQueued("human:a", busy.id)).toThrow(/not queued/);
    expect(mgr.cancelQueued("human:a", queued.id)).toMatchObject({ status: "backlog", last_update: "launch cancelled" });
    expect(mgr.waiting()).toEqual([]);
    expect(store.scheduling(queued.id)).toBeUndefined();
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
    expect(mgr.schedule()).toEqual([]);
    expect(store.get(queued.id).status).toBe("backlog");
  });

  it.each(["run", "todo"])("schedules ready descendants in parallel via %s and leaves the goal in its column", async mode => {
    const { store, mgr } = setup("sleep 5");
    const goal = store.create("human:a", { title: "goal" });
    const child = (title: string, parent_id = goal.id) => store.create("human:a", { title, parent_id, status: "todo" });
    const nested = child("nested");
    const parked = store.create("human:a", { title: "parked", parent_id: goal.id });
    const first = child("first", nested.id);
    const second = child("second");
    const third = child("third");
    const dependent = store.create("human:a", { title: "later", parent_id: goal.id, depends_on: [first.id], status: "todo" });
    const owned = child("owned");
    store.claim("human:a", owned.id);
    const unrelated = store.create("human:a", { title: "unrelated" });
    store.setStatus("human:a", unrelated.id, "backlog");
    const blocked = child("blocked");
    store.setStatus("human:a", blocked.id, "blocked");
    if (mode === "run") mgr.run("human:a", goal.id, { agent: "codex" });
    else store.setStatus("human:a", goal.id, "todo");
    mgr.schedule();
    expect(store.activeSessions().map(s => s.task_id)).toEqual([first.id, second.id]);
    expect(mgr.waiting()).toEqual(mode === "run" ? [third.id] : [third.id, parked.id]);
    expect(store.get(goal.id).status).toBe(mode === "run" ? "backlog" : "todo");
    expect(store.get(goal.id).last_update).toBe(`Verification waiting on ${blocked.id} blocked`);
    expect(store.sessionsForTask(goal.id)).toEqual([]);
    expect(() => store.setStatus("human:a", goal.id, "in_progress")).toThrow(new RegExp(`unfinished subtasks: .*#${third.id} "third"`));
    expect(() => store.move("human:a", goal.id, { status: "in_progress" })).toThrow(/unfinished subtasks/);
    expect(() => store.claim("human:a", goal.id)).toThrow(/unfinished subtasks/);
    expect(store.get(dependent.id).status).toBe("todo");
    expect(store.get(unrelated.id).status).toBe("backlog");
    expect(store.get(parked.id).status).toBe(mode === "run" ? "backlog" : "in_progress");
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
    store.setStatus("human:a", first.id, "done");
    const next = mgr.schedule();
    expect(next.map(s => s.task_id)).toEqual(mode === "run" ? [third.id, dependent.id] : [third.id, parked.id]);
    expect(store.get(parked.id).status).toBe(mode === "run" ? "backlog" : "in_progress");
    expect(next.every(s => s.agent === (mode === "run" ? "codex" : "claude"))).toBe(true);
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
  });

  it("recovers child failures and waits for merge evidence before one verification across restarts", async () => {
    const { dir, store, mgr, cfg } = setup("exit 1");
    const goal = store.create("human:a", { title: "goal" });
    const child = store.create("human:a", { title: "implementation", parent_id: goal.id, status: "todo" });
    mgr.run("human:a", goal.id);
    await until(() => !store.activeSessions().length);
    expect(store.get(goal.id).status).toBe("backlog");
    for (const status of ["in_progress", "blocked"] as const) {
      store.setStatus("human:a", child.id, status);
      expect(mgr.schedule()).toEqual([]);
      expect(store.get(goal.id).last_update).toContain(status === "in_progress" ? "failed" : status);
      const count = store.events(goal.id).length;
      mgr.schedule();
      expect(store.events(goal.id)).toHaveLength(count);
    }
    const url = "https://github.com/org/repo/pull/42";
    store.addArtifact("agent:a", child.id, url);
    expect(mgr.schedule()).toEqual([]);
    store.setStatus("human:a", child.id, "done");
    expect(store.get(goal.id).status).toBe("todo");
    expect(store.events(goal.id).at(-1)?.body).toBe("todo: ready for verification");
    expect(mgr.schedule()).toEqual([]);
    expect(store.get(goal.id).last_update).toContain("awaiting confirmed PR merge");
    store.recordMerge("system", child.id, { url, outcome: "merged", auto: false, reason: null });
    fakeClaude(dir, `echo "$@" > ${dir}/verification`);
    const restart = () => new SessionManager(new Store(cfg.dbPath), cfg, () => {});
    expect(restart().schedule().map(s => s.task_id)).toEqual([goal.id]);
    expect(store.get(goal.id).status).toBe("in_progress");
    expect(mgr.schedule()).toEqual([]);
    await until(() => !store.activeSessions().length);
    const instructions = readFileSync(join(dir, "verification"), "utf8");
    for (const part of [url, child.id, "Run relevant tests", "set_status blocked", "set_status in_review"])
      expect(instructions).toContain(part);
    expect(restart().schedule()).toEqual([]);
    expect(store.sessionsForTask(goal.id)).toHaveLength(1);
    store.setStatus("human:a", child.id, "in_progress");
    expect(() => store.setStatus("agent:a", goal.id, "in_review")).toThrow(/before review/);
    store.setStatus("human:a", child.id, "done");
    expect(store.setStatus("agent:a", goal.id, "in_review").status).toBe("in_review");
  });

  it("keeps reservations across retries and restart and skips existing sessions", async () => {
    const { dir, store, mgr, cfg } = setup("true", { maxSessions: 1 });
    const goal = store.create("human:a", { title: "goal" });
    const child = (title: string) => store.create("human:a", { title, parent_id: goal.id, status: "todo" });
    const previous = child("previous");
    await started(mgr, store, "human:a", previous.id);
    await until(() => !store.activeSessions().length);
    const first = child("first");
    const second = child("second");
    mgr.run("human:a", goal.id);
    mgr.run("human:a", goal.id);
    expect(mgr.waiting()).toEqual([second.id]);
    // The exit of first schedules second on the next tick without another Run.
    await until(() => store.sessionsForTask(second.id).length === 1);
    await until(() => !store.activeSessions().length);
    const reopened = new Store(join(dir, "t.db"));
    const restarted = new SessionManager(reopened, cfg, () => {});
    expect(restarted.schedule()).toEqual([]);
    for (const t of [previous, first, second]) expect(store.sessionsForTask(t.id)).toHaveLength(1);
    expect(store.sessionsForTask(goal.id)).toEqual([]);
  });

  it("schedules unassigned in_progress tasks and skips backlog", async () => {
    const { store, mgr } = setup(`sleep 5`, { maxSessions: 1 });
    const todo = store.create("human:a", { title: "backlog" });
    const first = store.create("human:a", { title: "first" });
    const second = store.create("human:a", { title: "second" });
    const taken = store.create("human:a", { title: "taken" });
    store.claim("human:a", taken.id);
    store.setStatus("human:a", first.id, "in_progress");
    store.setStatus("human:a", second.id, "in_progress");
    expect(mgr.schedule().map((s) => s.task_id)).toEqual([first.id]);
    expect(mgr.waiting()).toEqual([second.id]);
    expect(mgr.schedule()).toEqual([]);
    expect(store.activeSessions().map((s) => s.task_id)).toEqual([first.id]);
    store.setStatus("human:a", second.id, "backlog");
    expect(mgr.waiting()).toEqual([]);
    mgr.stopAll();
    await until(() => store.activeSessions().length === 0);
    expect(mgr.schedule()).toEqual([]);
    store.setStatus("human:a", second.id, "in_progress");
    expect(mgr.schedule().map((s) => s.task_id)).toEqual([second.id]);
    expect(store.get(todo.id).status).toBe("backlog");
    expect(store.sessionsForTask(todo.id)).toEqual([]);
    expect(store.sessionsForTask(taken.id)).toEqual([]);
    mgr.stopAll();
    await until(() => store.activeSessions().length === 0);
  });

  it("picks up ready Todo leaves when slots open and skips humans, backlog and dependencies", async () => {
    const { store, mgr, cfg } = setup("sleep 5", { maxSessions: 1 });
    const first = store.create("human:a", { title: "first", status: "todo" });
    const second = store.create("human:a", { title: "second", status: "todo" });
    const taken = store.create("human:a", { title: "taken", status: "todo" });
    store.claim("human:a", taken.id);
    const backlog = store.create("human:a", { title: "backlog" });
    const dependent = store.create("human:a", { title: "dependent", depends_on: [first.id], status: "todo" });
    expect(mgr.waiting()).toEqual([first.id, second.id]);
    expect(store.get(first.id).status).toBe("todo");
    expect(mgr.schedule().map(s => s.task_id)).toEqual([first.id]);
    expect(store.get(first.id).status).toBe("in_progress");
    expect(store.get(second.id).status).toBe("todo");
    expect(mgr.waiting()).toEqual([second.id]);
    expect(mgr.schedule()).toEqual([]);
    const grown = new SessionManager(store, { ...cfg, maxSessions: 2 }, () => {});
    expect(grown.schedule().map(s => s.task_id)).toEqual([second.id]);
    expect(grown.schedule()).toEqual([]);
    expect(store.activeSessions().map(s => s.task_id)).toEqual([first.id, second.id]);
    for (const t of [taken, backlog, dependent]) expect(store.sessionsForTask(t.id)).toEqual([]);
    expect(store.get(backlog.id).status).toBe("backlog");
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
    store.setStatus("human:a", first.id, "done");
    expect(mgr.schedule().map(s => s.task_id)).toEqual([dependent.id]);
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
  });

  it("does not restart a Todo task after a failure unless a human moves it back", async () => {
    const { store, mgr } = setup("exit 1");
    const t = store.create("human:a", { title: "x", status: "todo" });
    const [s] = mgr.schedule();
    await until(() => store.getSession(s!.id).status === "exited");
    expect(store.get(t.id).status).toBe("in_progress");
    expect(mgr.schedule()).toEqual([]);
    store.claim("agent:x", t.id);
    store.release("agent:x", t.id);
    expect(store.get(t.id).status).toBe("backlog");
    expect(mgr.waiting()).toEqual([]);
    expect(mgr.schedule()).toEqual([]);
    store.setStatus("agent:x", t.id, "todo");
    expect(mgr.schedule()).toEqual([]);
    store.setStatus("human:a", t.id, "todo");
    expect(mgr.schedule()).toHaveLength(1);
    await until(() => !store.activeSessions().length);
    expect(store.sessionsForTask(t.id)).toHaveLength(2);
  });

  it("promotes a Todo goal, starts its ready Todo children and leaves Backlog children alone", async () => {
    const { store, mgr } = setup("sleep 5");
    const goal = store.create("human:a", { title: "goal", status: "todo" });
    const ready = store.create("human:a", { title: "ready", parent_id: goal.id, status: "todo" });
    const later = store.create("human:a", { title: "later", parent_id: goal.id });
    expect(mgr.waiting()).toEqual([ready.id]);
    expect(store.get(goal.id).status).toBe("todo");
    expect(mgr.schedule().map(s => s.task_id)).toEqual([ready.id]);
    expect(store.get(goal.id).status).toBe("todo");
    expect(mgr.pickupReason(store.get(goal.id))).toBe("waiting on 2 of 2 subtasks");
    expect(store.get(later.id).status).toBe("backlog");
    expect(mgr.schedule()).toEqual([]);
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
  });

  it("readying a Backlog goal readies its children in dependency order and keeps the goal waiting on them", async () => {
    const { store, mgr } = setup("sleep 5");
    const goal = store.create("human:a", { title: "goal" });
    const first = store.create("human:a", { title: "first", parent_id: goal.id });
    const second = store.create("human:a", { title: "second", parent_id: goal.id, depends_on: [first.id] });
    expect(store.setStatus("human:a", goal.id, "todo").moved).toEqual([first.id, second.id]);
    expect(mgr.pickupReason(store.get(goal.id))).toBe("waiting on 2 of 2 subtasks");
    expect(mgr.pickupReason(store.get(second.id))).toBe(`waiting on #${first.id}`);
    expect(mgr.schedule().map(s => s.task_id)).toEqual([first.id]);
    expect(store.get(goal.id).status).toBe("todo");
    expect(store.get(second.id).status).toBe("todo");
    expect(store.setStatus("human:a", goal.id, "backlog").moved).toEqual([second.id]);
    expect(mgr.waiting()).toEqual([]);
    expect(store.get(first.id).status).toBe("in_progress");
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
  });

  it("verifies a goal once the last child is done or cancelled, keeping the agent Run chose", async () => {
    const { dir, store, mgr } = setup("true");
    const file = join(dir, "args.txt");
    fakeClaude(dir, `printf '%s\n' "$@" > ${file}`, "codex");
    const goal = store.create("human:a", { title: "goal" });
    const a = store.create("human:a", { title: "a", parent_id: goal.id });
    const b = store.create("human:a", { title: "b", parent_id: goal.id });
    mgr.run("human:a", goal.id, { agent: "codex" });
    expect(store.get(goal.id)).toMatchObject({ status: "backlog", last_update: "Waiting on 2 of 2 subtasks" });
    store.setStatus("human:a", a.id, "cancelled");
    expect(mgr.schedule()).toEqual([]);
    expect(store.get(goal.id)).toMatchObject({ status: "backlog", last_update: "Waiting on 1 of 2 subtasks" });
    store.setStatus("human:a", b.id, "done");
    expect(store.get(goal.id)).toMatchObject({ status: "todo", last_update: "ready for verification" });
    expect(mgr.pickupReason(store.get(goal.id))).toBe("ready for automatic pickup");
    const [session] = mgr.schedule();
    expect(session).toMatchObject({ task_id: goal.id, agent: "codex" });
    expect(store.get(goal.id).status).toBe("in_progress");
    await until(() => !store.activeSessions().length);
    expect(readFileSync(file, "utf8")).toContain(`Verify combined work for parent ${goal.id}`);
    expect(store.sessionsForTask(goal.id)).toHaveLength(1);
    expect(mgr.schedule()).toEqual([]);
  });

  it("starts verification from Run on a goal whose children are all finished", async () => {
    const { store, mgr } = setup("true");
    const goal = store.create("human:a", { title: "goal" });
    const child = store.create("human:a", { title: "child", parent_id: goal.id });
    store.setStatus("human:a", child.id, "done");
    expect(store.get(goal.id).status).toBe("todo");
    store.setStatus("human:a", goal.id, "backlog");
    expect(mgr.run("human:a", goal.id).status).toBe("in_progress");
    expect(store.activeSessions().map(s => s.task_id)).toEqual([goal.id]);
    await until(() => !store.activeSessions().length);
  });

  it("runs children in dependency order and explains what a waiting child is blocked by", async () => {
    const { store, mgr } = setup("sleep 5");
    const goal = store.create("human:a", { title: "goal" });
    const first = store.create("human:a", { title: "first", parent_id: goal.id, status: "todo" });
    const second = store.create("human:a", { title: "second", parent_id: goal.id, status: "todo" });
    store.setDependencies("human:a", second.id, [first.id]);
    expect(() => store.setDependencies("human:a", first.id, [second.id])).toThrow(/already runs after/);
    expect(() => store.setDependencies("human:a", first.id, [goal.id])).toThrow(/ancestor/);
    expect(store.events(second.id).at(-1)?.body).toBe(`runs after #${first.id}`);
    mgr.run("human:a", goal.id);
    expect(store.activeSessions().map(s => s.task_id)).toEqual([first.id]);
    expect(store.get(second.id).status).toBe("todo");
    expect(mgr.pickupReason(store.get(second.id))).toBe(`waiting on #${first.id}`);
    expect(store.board().find(t => t.id === second.id)).toMatchObject({ depends_on: [first.id], blocked_by: [first.id] });
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
    store.setStatus("human:a", first.id, "done");
    expect(store.board().find(t => t.id === second.id)).toMatchObject({ depends_on: [first.id], blocked_by: [] });
    expect(mgr.schedule().map(s => s.task_id)).toEqual([second.id]);
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
  });

  it("launches a queued task only once per stay in progress", async () => {
    const { store, mgr } = setup(`true`);
    const t = store.create("human:a", { title: "x" });
    store.setStatus("human:a", t.id, "in_progress");
    const [s] = mgr.schedule();
    await until(() => store.getSession(s!.id).status === "exited");
    expect(mgr.schedule()).toEqual([]);
    expect(mgr.waiting()).toEqual([]);
    store.setStatus("human:a", t.id, "todo");
    store.setStatus("human:a", t.id, "in_progress");
    expect(mgr.schedule()).toHaveLength(1);
    await until(() => store.activeSessions().length === 0);
  });

  it("pause and resume change status", async () => {
    const { store, mgr } = setup(`sleep 5`);
    const t = store.create("human:a", { title: "x" });
    const s = mgr.launch(t.id);
    await wait(100);
    expect(mgr.signal(s.id, "pause").status).toBe("paused");
    expect(mgr.signal(s.id, "resume").status).toBe("running");
    mgr.signal(s.id, "stop");
    await until(() => store.getSession(s.id).status === "exited");
  });

  it("runs project tasks in a worktree on a task branch", async () => {
    const { dir, store, mgr } = setup("true");
    const repo = join(dir, "repo");
    execFileSync("git", ["init", "-q", repo]);
    execFileSync("git", ["-C", repo, "commit", "-q", "--allow-empty", "-m", "init"]);
    const argsFile = join(dir, "args.txt");
    fakeClaude(dir, `pwd > ${argsFile}; printf '%s\\n' "$@" >> ${argsFile}`);
    store.addProject("demo", repo);
    const t = store.create("human:a", { title: "x" });
    expect(t.project_id).toBe(store.findProject("demo")?.id);
    const s = mgr.launch(t.id);
    await until(() => store.getSession(s.id).status === "exited");
    const wt = join(realpathSync(dir), "wt", `demo-${t.id}`);
    expect(store.getSession(s.id).cwd).toBe(wt);
    const out = readFileSync(argsFile, "utf8");
    expect(out.split("\n")[0]).toMatch(new RegExp(`demo-${t.id}$`));
    expect(out).toContain(`branch task/${t.id}`);
    expect(execFileSync("git", ["-C", repo, "branch", "--list", `task/${t.id}`]).toString()).toContain(`task/${t.id}`);
    expect(() => mgr.launch(store.create("human:a", { title: "y" }).id)).not.toThrow();
  });

  it("relaunch reuses the worktree and tells the agent to continue", async () => {
    const { dir, store, mgr } = setup("true");
    const repo = join(dir, "repo");
    execFileSync("git", ["init", "-q", repo]);
    execFileSync("git", ["-C", repo, "commit", "-q", "--allow-empty", "-m", "init"]);
    execFileSync("mkdir", ["-p", join(repo, "node_modules")]);
    const argsFile = join(dir, "args.txt");
    fakeClaude(dir, `printf '%s\\n' "$@" > ${argsFile}; git commit -q --allow-empty -m work; touch pending.txt`);
    store.addProject("demo", repo);
    const t = store.create("human:a", { title: "x" });
    const first = mgr.launch(t.id);
    await until(() => store.getSession(first.id).status === "exited");
    expect(readFileSync(argsFile, "utf8")).not.toContain("previous session");
    const local = join(store.getSession(first.id).cwd, "node_modules");
    const shared = join(realpathSync(repo), "node_modules");
    expect(existsSync(local)).toBe(false);
    writeFileSync(join(shared, "sentinel"), "intact");
    symlinkSync(shared, local); // Simulate a worktree created before dependency isolation.
    const second = mgr.launch(t.id);
    await until(() => store.getSession(second.id).status === "exited");
    expect(store.getSession(second.id).cwd).toBe(store.getSession(first.id).cwd);
    expect(existsSync(local)).toBe(false);
    expect(readFileSync(join(shared, "sentinel"), "utf8")).toBe("intact");
    expect(readFileSync(argsFile, "utf8")).toContain("previous session already worked on this branch");
    expect(store.get(t.id).last_update).toMatch(/continuing earlier work/);
  });

  it("installs dependencies with the repository's package manager before the agent starts", async () => {
    const { dir, store, mgr } = setup("true");
    const repo = join(dir, "repo");
    execFileSync("git", ["init", "-q", repo]);
    writeFileSync(join(repo, "package.json"), '{"name":"demo"}');
    writeFileSync(join(repo, "package-lock.json"), "{}");
    execFileSync("git", ["-C", repo, "add", "."]);
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", "init"]);
    const seen = join(dir, "seen.txt");
    fakeClaude(dir, `ls node_modules/.tt-deps.json > ${seen} 2>&1; touch keep.txt`);
    fakeClaude(dir, `pwd >> ${join(dir, "npm.txt")}; echo "$@" >> ${join(dir, "npm.txt")}; mkdir -p node_modules`, "npm");
    const path = process.env.PATH;
    process.env.PATH = `${dir}:${path}`;
    try {
      store.addProject("demo", repo);
      const t = store.create("human:a", { title: "x" });
      const s = mgr.launch(t.id);
      expect(store.get(t.id).last_update).toBe("installing dependencies with npm (no dependencies installed in this worktree)");
      await until(() => store.getSession(s.id).status === "exited");
      const wt = store.getSession(s.id).cwd;
      expect(readFileSync(join(dir, "npm.txt"), "utf8")).toBe(`${wt}\nci --no-audit --no-fund --prefer-offline\n`);
      expect(readFileSync(seen, "utf8").trim()).toBe("node_modules/.tt-deps.json");
      const updates = store.events(t.id).filter((e) => e.kind === "update").map((e) => e.body);
      expect(updates.some((u) => /^dependencies installed with npm ci .* in \d+s$/.test(u))).toBe(true);
      expect(existsSync(join(realpathSync(repo), "node_modules"))).toBe(false);

      const again = mgr.launch(store.create("human:a", { title: "y" }).id);
      await until(() => store.getSession(again.id).status === "exited");
      expect(readFileSync(join(dir, "npm.txt"), "utf8").split("\n").filter((l) => l.startsWith("ci"))).toHaveLength(2);
    } finally { process.env.PATH = path; }
  });

  it("starts the agent after a failed install and posts retry guidance; stop during install ends the session", async () => {
    const { dir, store, mgr } = setup("true");
    const repo = join(dir, "repo");
    execFileSync("git", ["init", "-q", repo]);
    writeFileSync(join(repo, "package.json"), '{"name":"demo"}');
    writeFileSync(join(repo, "pnpm-lock.yaml"), "");
    execFileSync("git", ["-C", repo, "add", "."]);
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", "init"]);
    fakeClaude(dir, "echo 'ERR_PNPM_OUTDATED_LOCKFILE' >&2; exit 1", "pnpm");
    const path = process.env.PATH;
    process.env.PATH = `${dir}:${path}`;
    try {
      store.addProject("demo", repo);
      const t = store.create("human:a", { title: "x" });
      const s = mgr.launch(t.id);
      await until(() => store.getSession(s.id).status === "exited");
      const failed = store.events(t.id).find((e) => e.kind === "update" && e.body.startsWith("dependency install failed"))!.body;
      expect(failed).toContain("pnpm install --frozen-lockfile --prefer-offline exited with code 1");
      expect(failed).toContain("ERR_PNPM_OUTDATED_LOCKFILE");
      expect(failed).toContain(`run \`pnpm install --frozen-lockfile --prefer-offline\` in ${store.getSession(s.id).cwd} or relaunch the task to retry`);
      expect(store.getSession(s.id).exit_reason).toBe("completed");

      fakeClaude(dir, "sleep 5", "pnpm");
      const t2 = store.create("human:a", { title: "y" });
      const slow = mgr.launch(t2.id);
      expect(() => mgr.signal(slow.id, "pause")).toThrow(/still installing dependencies/);
      const stopped = mgr.signal(slow.id, "stop");
      expect(stopped.status).toBe("exited");
      expect(stopped.exit_reason).toBe("stopped");
      expect(store.get(t2.id).last_update).toBe("stopped while installing dependencies");
      expect(store.activeSessions()).toEqual([]);
    } finally { process.env.PATH = path; }
  });

  it("removes a clean worktree on exit and recreates it from the branch on relaunch", async () => {
    const { dir, store, mgr } = setup("true");
    const repo = join(dir, "repo");
    execFileSync("git", ["init", "-q", repo]);
    execFileSync("git", ["-C", repo, "commit", "-q", "--allow-empty", "-m", "init"]);
    const argsFile = join(dir, "args.txt");
    fakeClaude(dir, `printf '%s\\n' "$@" > ${argsFile}; git commit -q --allow-empty -m work`);
    store.addProject("demo", repo);
    const t = store.create("human:a", { title: "x" });
    const first = mgr.launch(t.id);
    await until(() => store.getSession(first.id).status === "exited");
    const wt = store.getSession(first.id).cwd;
    expect(existsSync(wt)).toBe(false);
    expect(execFileSync("git", ["-C", repo, "worktree", "list"]).toString()).not.toContain(wt);
    const second = mgr.launch(t.id);
    await until(() => store.getSession(second.id).status === "exited");
    expect(store.getSession(second.id).cwd).toBe(wt);
    expect(readFileSync(argsFile, "utf8")).toContain("previous session already worked on this branch");
    expect(execFileSync("git", ["-C", repo, "log", "--oneline", `task/${t.id}`]).toString().trim().split("\n")).toHaveLength(3);
  });

  it("keeps a worktree with uncommitted changes and reuses it", async () => {
    const { dir, store, mgr } = setup("true");
    const repo = join(dir, "repo");
    execFileSync("git", ["init", "-q", repo]);
    execFileSync("git", ["-C", repo, "commit", "-q", "--allow-empty", "-m", "init"]);
    fakeClaude(dir, "echo draft > notes.txt");
    store.addProject("demo", repo);
    const t = store.create("human:a", { title: "x" });
    const first = mgr.launch(t.id);
    await until(() => store.getSession(first.id).status === "exited");
    const wt = store.getSession(first.id).cwd;
    expect(existsSync(join(wt, "notes.txt"))).toBe(true);
    const second = mgr.launch(t.id);
    await until(() => store.getSession(second.id).status === "exited");
    expect(store.getSession(second.id).cwd).toBe(wt);
  });

  // A worktree git has forgotten: the admin entry is gone but the directory and its .git file remain.
  const orphanRepo = (dir: string, store: Store) => {
    const repo = join(dir, "repo");
    execFileSync("git", ["init", "-q", repo]);
    execFileSync("git", ["-C", repo, "commit", "-q", "--allow-empty", "-m", "init"]);
    store.addProject("demo", repo);
    const t = store.create("human:a", { title: "x" });
    mkdirSync(join(dir, "wt"), { recursive: true });
    const wt = join(realpathSync(join(dir, "wt")), `demo-${t.id}`);
    const unregister = () => {
      execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", `task/${t.id}`, wt]);
      rmSync(join(repo, ".git", "worktrees"), { recursive: true });
      expect(execFileSync("git", ["-C", repo, "worktree", "list"]).toString()).not.toContain(wt);
    };
    return { repo, t, wt, unregister };
  };

  it("removes a clean orphaned worktree directory and relaunches", async () => {
    const { dir, store, mgr } = setup("true");
    const { repo, t, wt, unregister } = orphanRepo(dir, store);
    unregister();
    const s = mgr.launch(t.id);
    await until(() => store.getSession(s.id).status === "exited");
    expect(store.getSession(s.id).cwd).toBe(wt);
    expect(existsSync(wt)).toBe(false);
    expect(execFileSync("git", ["-C", repo, "worktree", "list"]).toString()).not.toContain(wt);
    expect(store.events(t.id).map((e) => e.body).some((b) => b.includes("orphan"))).toBe(false);
  });

  it("moves a dirty orphaned worktree directory aside, records it, and relaunches", async () => {
    const { dir, store, mgr } = setup("true");
    const { t, wt, unregister } = orphanRepo(dir, store);
    unregister();
    writeFileSync(join(wt, "draft.txt"), "wip");
    const s = mgr.launch(t.id);
    await until(() => store.getSession(s.id).status === "exited");
    expect(store.getSession(s.id).cwd).toBe(wt);
    expect(existsSync(join(wt, "draft.txt"))).toBe(false);
    const moved = store.events(t.id).map((e) => e.body).find((b) => b.startsWith("moved orphaned worktree directory"));
    expect(moved).toMatch(new RegExp(`to ${wt}\\.orphan-`));
    const target = moved!.slice(moved!.indexOf(" to ") + 4);
    expect(readFileSync(join(target, "draft.txt"), "utf8")).toBe("wip");
  });

  it("deletes a non-git leftover directory and relaunches", async () => {
    const { dir, store, mgr } = setup("true");
    const { t, wt } = orphanRepo(dir, store);
    mkdirSync(join(wt, "junk"), { recursive: true });
    writeFileSync(join(wt, "junk", "file.txt"), "x");
    const s = mgr.launch(t.id);
    await until(() => store.getSession(s.id).status === "exited");
    expect(store.getSession(s.id).cwd).toBe(wt);
    expect(existsSync(join(wt, "junk"))).toBe(false);
    expect(store.events(t.id).map((e) => e.body).some((b) => b.includes("orphan"))).toBe(false);
  });

  it("checks out the task branch in a registered worktree left detached", async () => {
    const { dir, store, mgr } = setup("true");
    const { repo, t, wt } = orphanRepo(dir, store);
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", "--detach", wt]);
    writeFileSync(join(wt, "keep.txt"), "untracked");
    const s = mgr.launch(t.id);
    await until(() => store.getSession(s.id).status === "exited");
    expect(store.getSession(s.id).cwd).toBe(wt);
    expect(execFileSync("git", ["-C", repo, "worktree", "list", "--porcelain"]).toString()).toContain(`branch refs/heads/task/${t.id}`);
    expect(existsSync(join(wt, "keep.txt"))).toBe(true);
    expect(store.events(t.id).map((e) => e.body).some((b) => b.includes("orphan"))).toBe(false);
  });

  it("moves a registered worktree aside when its local changes block the branch switch", async () => {
    const { dir, store, mgr } = setup("true");
    const { repo, t, wt } = orphanRepo(dir, store);
    writeFileSync(join(repo, "a.txt"), "base");
    execFileSync("git", ["-C", repo, "add", "a.txt"]);
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", "base"]);
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", "--detach", wt, "HEAD~1"]);
    writeFileSync(join(wt, "a.txt"), "conflicting");
    const s = mgr.launch(t.id);
    await until(() => store.getSession(s.id).status === "exited");
    expect(store.getSession(s.id).cwd).toBe(wt);
    const moved = store.events(t.id).map((e) => e.body).find((b) => b.startsWith("moved orphaned worktree directory"));
    const target = moved!.slice(moved!.indexOf(" to ") + 4);
    expect(readFileSync(join(target, "a.txt"), "utf8")).toBe("conflicting");
    expect(execFileSync("git", ["-C", repo, "worktree", "list"]).toString()).toContain(target);
  });

  it("reconciles orphaned task directories on startup", () => {
    const { dir, store, cfg } = setup("true");
    const { t, wt, unregister } = orphanRepo(dir, store);
    unregister();
    writeFileSync(join(wt, "draft.txt"), "wip");
    const other = store.create("human:a", { title: "y" });
    const junk = join(realpathSync(join(dir, "wt")), `demo-${other.id}`);
    mkdirSync(junk, { recursive: true });
    writeFileSync(join(junk, "stray"), "x");
    new SessionManager(store, cfg, () => {});
    expect(existsSync(wt)).toBe(false);
    expect(existsSync(junk)).toBe(false);
    expect(store.events(t.id).map((e) => e.body).some((b) => b.startsWith("moved orphaned worktree directory"))).toBe(true);
    expect(store.events(other.id).map((e) => e.body).some((b) => b.includes("orphan"))).toBe(false);
  });

  it("rejects a missing project path", () => {
    const { store, mgr } = setup("true");
    store.addProject("ghost", "/definitely/not/here");
    const t = store.create("human:a", { title: "x" });
    expect(() => mgr.launch(t.id)).toThrow(StoreError);
  });

  it("re-adopts live sessions on restart and notices when they end", async () => {
    const { dir, store, mgr } = setup("sleep 5");
    const t = store.create("human:a", { title: "x" });
    const s = mgr.launch(t.id);
    await until(() => store.getSession(s.id).pid !== null);
    const again = new SessionManager(store, { worktreeDir: join(dir, "wt"), fallbackCwd: tmpdir(), dbPath: join(dir, "t.db"), maxSessions: 3, maxPerGoal: 2, claudeBin: "true", extraArgs: [], codexBin: "true", codexArgs: [] }, () => {});
    expect(store.getSession(s.id).status).toBe("running");
    expect(() => again.launch(store.create("human:a", { title: "y" }).id)).not.toThrow();
    again.signal(s.id, "stop");
    await until(() => store.getSession(s.id).status === "exited", 6000);
  });

  it("queues a chat message for the next slot ahead of Todo pickups and records the wait", async () => {
    const { store, mgr } = setup("sleep 5", { maxSessions: 1 });
    const busy = store.create("human:a", { title: "busy" });
    await started(mgr, store, "human:a", busy.id);
    const todo = store.create("human:a", { title: "todo", status: "todo" });
    const chat = store.create("human:a", { title: "chat" });
    expect(mgr.waiting()).toEqual([todo.id]);

    const r = mgr.message(chat.id, "what is the status?", "human:a");
    expect(r).toEqual({ session: null, queued: true });
    expect(mgr.chatWaiting()).toEqual([chat.id]);
    expect(mgr.pendingMessages(chat.id)).toEqual(["what is the status?"]);
    expect(mgr.conversation(chat.id).at(-1)).toMatchObject({ role: "queued", kind: "next_in_line", text: "what is the status?" });
    expect(store.get(chat.id).last_update).toBe("Waiting for a slot, next in line");
    expect(mgr.schedule()).toEqual([]);
    expect(store.get(todo.id).status).toBe("todo");

    mgr.stopAll();
    await until(() => !store.activeSessions().length);
    expect(mgr.schedule()).toEqual([]);
    const active = store.activeSessions();
    expect(active.map((s) => s.task_id)).toEqual([chat.id]);
    expect(mgr.chatWaiting()).toEqual([]);
    expect(mgr.pendingMessages(chat.id)).toEqual([]);
    expect(store.get(todo.id).status).toBe("todo");
    expect(store.events(chat.id).map((e) => e.body)).toContain(`resumed Claude Code as session ${active[0]!.id} with a message`);
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
  });

  it("keeps one slot free for chat when a project reserves it", async () => {
    const { store, mgr } = setup("sleep 5", { maxSessions: 2 });
    const project = store.addProject("p", tmpdir());
    store.setReserveChatSlot(project.id, true);
    expect(store.getProject(project.id).reserve_chat_slot).toBe(true);
    const first = store.create("human:a", { title: "first", status: "todo" });
    const second = store.create("human:a", { title: "second", status: "todo" });
    expect(mgr.schedule().map((s) => s.task_id)).toEqual([first.id]);
    expect(mgr.schedule()).toEqual([]);
    expect(mgr.pickupReason(store.get(second.id))).toBe("waiting for a slot (1/2 running, one reserved for chat)");

    const chat = store.create("human:a", { title: "chat" });
    const r = mgr.message(chat.id, "hello", "human:a");
    expect(r.queued).toBe(false);
    expect(store.activeSessions().map((s) => s.task_id).sort()).toEqual([first.id, chat.id].sort());
    expect(mgr.message(store.create("human:a", { title: "late" }).id, "hi", "human:a").queued).toBe(true);
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
  });

  it("messages resume the same conversation and actor, and queue while a run is live", async () => {
    const { dir, store, mgr } = setup("true");
    const argsFile = join(dir, "args.txt");
    fakeClaude(dir, `printf '%s\\n' "$TT_ACTOR" "$@" >> ${argsFile}; printf '%s\\n' '{"type":"assistant","message":{"content":[{"type":"text","text":"ok"}]}}'`);
    const t = store.create("human:a", { title: "x" });
    const first = mgr.launch(t.id);
    expect(first.conversation_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.actor).toBe(`agent:${first.id}`);
    await until(() => store.getSession(first.id).status === "exited");
    expect(readFileSync(argsFile, "utf8")).toContain(`--session-id\n${first.conversation_id}`);

    const r = mgr.message(t.id, "please rebase", "human:a");
    expect(r.queued).toBe(false);
    const second = r.session!;
    expect(second.id).not.toBe(first.id);
    expect(second.conversation_id).toBe(first.conversation_id);
    expect(second.actor).toBe(first.actor);
    await until(() => store.getSession(second.id).status === "exited");
    const out = readFileSync(argsFile, "utf8");
    expect(out).toContain(`--resume\n${first.conversation_id}`);
    expect(out).toContain("please rebase");
    expect(out).toContain("superseding earlier merge instructions");
    expect(out.split("\n").filter((l) => l === first.actor).length).toBe(2);

    const conv = mgr.conversation(t.id);
    expect(conv.map((c) => c.role)).toEqual(["system", "agent", "user", "system", "agent"]);
    expect(conv[2]).toMatchObject({ role: "user", text: "please rebase" });

    fakeClaude(dir, `sleep 0.6; printf '%s\\n' "$@" >> ${argsFile}`);
    const third = mgr.message(t.id, "one more", "human:a");
    const queued = mgr.message(t.id, "and another", "human:a");
    expect(queued.queued).toBe(true);
    expect(mgr.pendingMessages(t.id)).toEqual(["and another"]);
    expect(mgr.conversation(t.id).at(-1)).toMatchObject({ role: "queued", text: "and another" });
    expect(mgr.message(t.id, "merge it", "agent:b").queued).toBe(true);
    await until(() => store.sessionsForTask(t.id).length === 4, 6000);
    expect(mgr.pendingMessages(t.id)).toEqual([]);
    await until(() => store.sessionsForTask(t.id).every((x) => x.status === "exited"), 6000);
    expect(readFileSync(argsFile, "utf8")).toContain(JSON.stringify([
      { text: "and another", human: true }, { text: "merge it", human: false },
    ]));
    void third;
  });

  it("removes a queued message so only the rest is delivered, leaving no trace in the conversation", async () => {
    const { dir, store, mgr } = setup("true");
    const argsFile = join(dir, "args.txt");
    fakeClaude(dir, `sleep 0.6; printf '%s\\n' "$@" >> ${argsFile}`);
    const t = store.create("human:a", { title: "x" });
    mgr.message(t.id, "start", "human:a");
    mgr.message(t.id, "withdrawn-one", "human:a");
    mgr.message(t.id, "second", "human:a");
    const [first, second] = mgr.pendingQueue(t.id);
    expect([first!.text, second!.text]).toEqual(["withdrawn-one", "second"]);
    expect(mgr.conversation(t.id).filter((c) => c.role === "queued").map((c) => c.id)).toEqual([first!.id, second!.id]);

    mgr.removePending(t.id, first!.id);
    expect(mgr.pendingMessages(t.id)).toEqual(["second"]);
    expect(() => mgr.removePending(t.id, first!.id)).toThrow(/no queued message/);
    expect(store.events(t.id).filter((e) => e.kind === "message").map((e) => e.body)).toEqual(["start", "second"]);
    expect(mgr.conversation(t.id).some((c) => c.text === "withdrawn-one")).toBe(false);

    await until(() => store.sessionsForTask(t.id).length === 2, 6000);
    await until(() => store.sessionsForTask(t.id).every((x) => x.status === "exited"), 6000);
    const out = readFileSync(argsFile, "utf8");
    expect(out).toContain(JSON.stringify([{ text: "second", human: true }]));
    expect(out).not.toContain("withdrawn-one");
    expect(mgr.pendingMessages(t.id)).toEqual([]);
  });

  it("allows explicit human PR requests on Codex follow-up but not agent or poll instructions", async () => {
    const { dir, store, mgr } = setup("true");
    const file = join(dir, "args.txt");
    fakeClaude(dir, `printf '%s\\n' "$@" > ${file}`, "codex");
    const task = store.create("human:a", { title: "x" });
    const output = async (id: string) => {
      await until(() => store.getSession(id).status === "exited");
      return readFileSync(file, "utf8");
    };
    const initial = await output(mgr.launch(task.id, { agent: "codex" }).id);
    expect(initial).toContain("Leave PRs in review by default");
    const human = await output(mgr.message(task.id, "merge this PR", "human:a").session!.id);
    expect(human).toContain('"human":true');
    expect(human).toContain("without a second override");
    expect(human).toContain("Confirm GitHub reports MERGED");
    expect(human).not.toContain("Never merge");
    expect(await output(mgr.message(task.id, "merge this PR", "agent:b").session!.id)).toContain("Do not merge.");
    expect(await output(mgr.deliver(task.id, "poll: merge").session!.id)).toContain("Do not merge.");
  });

  it("records why each session ended and distinguishes an unrecorded reason", async () => {
    const { store, mgr } = setup("exit 0");
    const ok = mgr.launch(store.create("human:a", { title: "ok" }).id);
    await until(() => store.getSession(ok.id).status === "exited");
    expect(store.getSession(ok.id)).toMatchObject({ exit_code: 0, exit_reason: "completed" });

    const { store: st2, mgr: m2 } = setup("sleep 5");
    const run = m2.launch(st2.create("human:a", { title: "y" }).id);
    await until(() => st2.getSession(run.id).pid !== null);
    expect(m2.signal(run.id, "pause").status).toBe("paused");
    expect(st2.getSession(run.id).exit_reason).toBeNull();
    expect(m2.signal(run.id, "resume").status).toBe("running");
    m2.signal(run.id, "stop");
    await until(() => st2.getSession(run.id).status === "exited");
    expect(st2.getSession(run.id)).toMatchObject({ exit_code: null, exit_reason: "stopped" });

    const killed = m2.launch(st2.create("human:a", { title: "z" }).id);
    await until(() => st2.getSession(killed.id).pid !== null);
    process.kill(st2.getSession(killed.id).pid!, "SIGKILL");
    await until(() => st2.getSession(killed.id).status === "exited");
    expect(st2.getSession(killed.id)).toMatchObject({ exit_code: null, exit_reason: "killed" });

    const { store: st3, mgr: m3 } = setup("exit 3");
    const t3 = st3.create("human:a", { title: "fail fast" });
    const quick = m3.launch(t3.id);
    await until(() => st3.getSession(quick.id).status === "exited");
    expect(st3.getSession(quick.id)).toMatchObject({ exit_code: 3, exit_reason: "startup_failed" });
    const claimed = st3.create("human:a", { title: "fail late" });
    const late = m3.launch(claimed.id);
    st3.claim(late.actor, claimed.id);
    await until(() => st3.getSession(late.id).status === "exited");
    expect(st3.getSession(late.id)).toMatchObject({ exit_code: 3, exit_reason: "failed" });

    const legacy = st3.createSession(t3.id, "/tmp");
    st3.setSessionStatus(legacy.id, "exited", null);
    expect(st3.getSession(legacy.id).exit_reason).toBeNull();
  });

  it("exposes project, task, pending question and last activity on the agent graph", async () => {
    const { dir, store, mgr } = setup(`echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"ls"}}]}}'; echo '{"type":"assistant","message":{"content":[{"type":"text","text":"done"}]}}'; sleep 5`);
    const repo = join(dir, "repo");
    execFileSync("git", ["init", "-q", repo]);
    const p = store.addProject("demo", repo);
    const t = store.create("human:a", { title: "graph me", project: p.id });
    const s = mgr.launch(t.id);
    await until(() => mgr.log(s.id).lines.length === 2);
    store.claim(s.actor, t.id);
    store.needsHuman(s.actor, t.id, "Which colour?");
    const node = mgr.graph().nodes.find(n => n.id === s.id)!;
    expect(node).toMatchObject({ project: "demo", project_id: p.id, task_title: "graph me", task_status: "blocked", question: "Which colour?", poll: null, exit_reason: null, last_activity: "done" });
    expect(Date.parse(node.last_activity_at!)).toBeGreaterThan(Date.parse(s.started_at) - 1000);

    const blank = store.createSession(t.id, "/tmp");
    const silent = mgr.graph().nodes.find(n => n.id === blank.id)!;
    expect(silent).toMatchObject({ last_activity_at: null, last_activity: null, question: "Which colour?" });
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
    expect(mgr.graph().nodes.find(n => n.id === s.id)).toMatchObject({ exit_reason: "stopped", question: null });
  });

  it("marks orphaned sessions exited on startup", () => {
    const dir = mkdtempSync(join(tmpdir(), "tt-sess-"));
    const db = join(dir, "t.db");
    const store = new Store(db);
    const t = store.create("human:a", { title: "x" });
    const s = store.createSession(t.id, "/tmp");
    store.setSessionPid(s.id, 999999);
    new SessionManager(store, { worktreeDir: join(dir, "wt"), fallbackCwd: tmpdir(), dbPath: db, maxSessions: 1, maxPerGoal: 1, claudeBin: "true", extraArgs: [], codexBin: "true", codexArgs: [] }, () => {});
    expect(store.getSession(s.id).status).toBe("exited");
  });
});

it("resolves auto-merge conflicts with the selected model and requests a refresh on exit", async () => {
  const { dir, store, mgr } = setup('echo "$@" > ../args');
  const repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", repo]);
  execFileSync("git", ["-C", repo, "commit", "-q", "--allow-empty", "-m", "init"]);
  store.addProject("demo", repo);
  const t = store.create("human:a", { title: "x" });
  const url = "https://github.com/demo/repo/pull/42";
  store.addArtifact("human:a", t.id, url);
  store.setStatus("human:a", t.id, "done");
  let refreshed = false;
  const resolve = () => mgr.launch(t.id, { model: "test-model", onResolved: () => { refreshed = true; } });
  expect(resolve).toThrow(/conflicting PR/);
  store.recordMerge("system", t.id, { auto: true, outcome: "skipped", reason: "PR has merge conflicts", url });
  const session = resolve();
  expect(session.model).toBe("test-model");
  expect(resolve).toThrow(/running session/);
  await until(() => refreshed);
  expect(readFileSync(join(dir, "wt", "args"), "utf8")).toContain("origin/master");
  expect(store.events(t.id).at(-1)?.body).toContain("completed");
  store.close();
});

const conflictSetup = (body: string, opts: Partial<{ maxSessions: number; maxPerGoal: number; maxResolvers: number }> = {}) => {
  const ctx = setup(body, opts);
  const repo = join(ctx.dir, "repo");
  execFileSync("git", ["init", "-q", repo]);
  execFileSync("git", ["-C", repo, "commit", "-q", "--allow-empty", "-m", "init"]);
  const project = ctx.store.addProject("demo", repo);
  const conflicting = (title: string, url: string, base: string) => {
    const t = ctx.store.create("human:a", { title, project: project.id });
    ctx.store.claim("agent:x", t.id);
    ctx.store.addArtifact("agent:x", t.id, url);
    ctx.store.putPrStatus(url, { state: "open", checks: { state: "none", total: 0, pending: 0, failed: 0 }, review: "none", mergeability: "conflicts", base_oid: base, error: null });
    return ctx.store.get(t.id);
  };
  return { ...ctx, project, conflicting };
};

describe("automatic conflict resolution", () => {
  it("runs from its own pool: a full normal pool does not block a resolver and a resolver does not block normal pickup", async () => {
    const { store, mgr, conflicting } = conflictSetup("sleep 5", { maxSessions: 1 });
    const url = "https://github.com/demo/repo/pull/1";
    const queued = store.create("human:a", { title: "queued" });
    store.setStatus("human:a", queued.id, "in_progress");
    const todo = store.create("human:a", { title: "todo", status: "todo" });
    const review = conflicting("review", url, "aaa");
    expect(mgr.waiting()).toEqual([review.id, queued.id, todo.id]);
    const [session, second] = mgr.schedule();
    expect(session).toMatchObject({ task_id: review.id, resolving: 1 });
    expect(second).toMatchObject({ task_id: queued.id, resolving: 0 });
    expect(store.activeSessions().map(s => s.task_id)).toEqual([review.id, queued.id]);
    expect(store.board().find(t => t.id === review.id)?.conflict_resolution).toBe("resolving");
    expect(store.events(review.id).filter(e => e.kind === "conflict").map(e => e.body)).toEqual([`auto-resolve started (base aaa) ${url}`]);
    expect(store.get(todo.id).status).toBe("todo");
    expect(mgr.waiting()).toEqual([todo.id]);
    expect(mgr.pickupReason(store.get(todo.id))).toBe("waiting for a slot (1/1 running)");
    expect(() => mgr.launch(todo.id)).toThrow(/max 1 concurrent sessions/);
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
    expect(store.lastConflictEvent(review.id)?.body).toMatch(/stopped/);
  });

  it("queues further conflicts in the resolver pool oldest PR first and reports the pool as the waiting reason", async () => {
    const { store, mgr, conflicting } = conflictSetup("sleep 5", { maxSessions: 3 });
    const url = (n: number) => `https://github.com/demo/repo/pull/${n}`;
    const newer = conflicting("newer", url(1), "aaa");
    const older = conflicting("older", url(2), "aaa");
    const undated = conflicting("undated", url(3), "aaa");
    store.putPrStatus(url(1), { ...store.prStatuses().get(url(1))!, created_at: "2026-12-02T00:00:00Z" });
    store.putPrStatus(url(2), { ...store.prStatuses().get(url(2))!, created_at: "2026-12-01T00:00:00Z" });
    expect(mgr.waiting()).toEqual([older.id, newer.id, undated.id]);
    expect(mgr.schedule().map(s => s.task_id)).toEqual([older.id]);
    expect(store.activeSessions()).toHaveLength(1);
    expect(mgr.slotReason(newer.id)).toBe("waiting for a resolver slot, 1 of 1 resolving");
    expect(() => mgr.launch(newer.id, { onResolved: () => {} })).toThrow(/max 1 concurrent conflict resolvers/);
    expect(store.events(newer.id).filter(e => e.kind === "conflict")).toEqual([]);
    const normal = store.create("human:a", { title: "normal", status: "todo" });
    expect(mgr.pickupReason(store.get(normal.id))).toBe("ready for automatic pickup");
    expect(mgr.schedule().map(s => s.task_id)).toEqual([normal.id]);
    expect(mgr.setLimits({ max_resolvers: 2 }).max_resolvers).toBe(2);
    expect(store.activeSessions().filter(s => s.resolving).map(s => s.task_id)).toEqual([older.id, newer.id]);
    expect(mgr.slotReason(undated.id)).toBe("waiting for a resolver slot, 2 of 2 resolving");
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
  });

  it("retries once per base commit, again after GitHub reports fresh conflicts, on request, and gives up after two attempts per base", async () => {
    const { store, mgr, conflicting } = conflictSetup("true");
    const url = "https://github.com/demo/repo/pull/2";
    const t = conflicting("x", url, "aaa");
    const resolved: string[] = [];
    mgr.onConflictResolved = (id) => resolved.push(id);
    const status = () => store.prStatuses().get(url)!;
    const runOnce = async () => { expect(mgr.schedule().map(s => s.task_id)).toEqual([t.id]); const n = resolved.length; await until(() => resolved.length === n + 1); };
    await runOnce();
    expect(mgr.schedule()).toEqual([]);
    expect(store.lastConflictEvent(t.id)?.body).toBe(`auto-resolve skipped: waiting for a new master commit (${url})`);
    store.putPrStatus(url, { ...status(), base_oid: "bbb" });
    await runOnce();
    expect(mgr.schedule()).toEqual([]);
    store.putPrStatus(url, { ...status(), mergeability: "clean" });
    store.putPrStatus(url, { ...status(), mergeability: "conflicts" });
    expect(store.lastConflictEvent(t.id)?.body).toBe(`conflicts returned (base bbb) ${url}`);
    await runOnce();
    expect(mgr.schedule()).toEqual([]);
    expect(store.lastConflictEvent(t.id)?.body).toBe(`auto-resolve skipped: needs manual conflict resolution (${url})`);
    expect(store.board().find(x => x.id === t.id)?.conflict_resolution).toBe("manual");
    expect(store.autoResolveAttempts(t.id, url, "bbb")).toEqual({ count: 2, lastBase: "bbb", triggered: false, retry: false });
    store.requestResolveRetry("human:a", t.id);
    expect(store.board().find(x => x.id === t.id)?.conflict_resolution).toBeNull();
    await runOnce();
    expect(mgr.schedule()).toEqual([]);
    expect(store.board().find(x => x.id === t.id)?.conflict_resolution).toBe("manual");
    store.putPrStatus(url, { ...status(), base_oid: "ccc" });
    expect(store.autoResolveAttempts(t.id, url, "ccc")).toEqual({ count: 0, lastBase: "bbb", triggered: false, retry: false });
    await runOnce();
    expect(mgr.launch(t.id, { onResolved: () => {} }).task_id).toBe(t.id);
    await until(() => !store.activeSessions().length);
  });

  it("regression: four conflicting PRs retry once the remote base moves, even though local master never did", async () => {
    const { dir, store, mgr, conflicting } = conflictSetup("true", { maxResolvers: 4 });
    const repo = join(dir, "repo");
    const localMaster = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"]).toString().trim();
    const url = (n: number) => `https://github.com/demo/repo/pull/${n}`;
    const prs = [92, 96, 97, 99].map(n => ({ n, task: conflicting(`pr ${n}`, url(n), "f67852f") }));
    const resolved: string[] = [];
    mgr.onConflictResolved = (id) => resolved.push(id);
    expect(mgr.schedule().map(s => s.task_id)).toEqual(prs.map(p => p.task.id));
    await until(() => resolved.length === 4);
    for (let i = 0; i < 3; i++) expect(mgr.schedule()).toEqual([]);
    for (const { n, task } of prs) {
      // Exits of sibling resolvers re-run the scheduler while this one is still running, which records a skip for it.
      expect(store.events(task.id).filter(e => e.kind === "conflict" && e.body.startsWith("auto-resolve") && !e.body.includes("already running")).map(e => e.body)).toEqual([
        `auto-resolve started (base f67852f) ${url(n)}`, `auto-resolve skipped: waiting for a new master commit (${url(n)})`,
      ]);
    }
    for (const { n } of prs) store.putPrStatus(url(n), { ...store.prStatuses().get(url(n))!, base_oid: "a9f149c" });
    expect(execFileSync("git", ["-C", repo, "rev-parse", "HEAD"]).toString().trim()).toBe(localMaster);
    expect(mgr.schedule().map(s => s.task_id)).toEqual(prs.map(p => p.task.id));
    await until(() => resolved.length === 8);
    for (const { n, task } of prs) expect(store.autoResolveAttempts(task.id, url(n), "a9f149c")).toMatchObject({ count: 1, lastBase: "a9f149c" });
    expect(mgr.schedule()).toEqual([]);
  });

  it("skips drafts, human assignees, running sessions and projects that opted out, recording each reason once", async () => {
    const { store, mgr, project, conflicting } = conflictSetup("sleep 5");
    const url = (n: number) => `https://github.com/demo/repo/pull/${n}`;
    const draft = conflicting("draft", url(3), "aaa");
    store.putPrStatus(url(3), { ...store.prStatuses().get(url(3))!, state: "draft" });
    const human = conflicting("human", url(4), "aaa");
    store.unassign("human:a", human.id);
    store.claim("human:tim", human.id);
    store.setStatus("human:tim", human.id, "in_review");
    const off = conflicting("off", url(5), "aaa");
    expect(mgr.schedule().length).toBe(1);
    expect(store.activeSessions().map(s => s.task_id)).toEqual([off.id]);
    mgr.schedule();
    expect(store.events(draft.id).filter(e => e.kind === "conflict").map(e => e.body)).toEqual([`auto-resolve skipped: PR is a draft (${url(3)})`]);
    expect(store.events(human.id).filter(e => e.kind === "conflict").map(e => e.body)).toEqual([`auto-resolve skipped: tim is assigned (${url(4)})`]);
    expect(store.events(off.id).filter(e => e.kind === "conflict").map(e => e.body)).toEqual([`auto-resolve started (base aaa) ${url(5)}`, `auto-resolve skipped: a session is already running (${url(5)})`]);
    mgr.stopAll();
    await until(() => !store.activeSessions().length);
    store.setAutoResolve(project.id, false);
    store.putPrStatus(url(3), { ...store.prStatuses().get(url(3))!, state: "open" });
    expect(mgr.waiting()).toEqual([]);
    expect(store.setAutoResolve(project.id, true).auto_resolve).toBe(true);
    expect(mgr.waiting()).toEqual([draft.id]);
  });
});
