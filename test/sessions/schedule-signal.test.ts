import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Store } from "../../src/store.js";
import { SessionManager } from "../../src/sessions/index.js";

vi.setConfig({ testTimeout: 30_000 });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await wait(25);
  expect(cond()).toBe(true);
};

const setup = (body: string) => {
  const dir = mkdtempSync(join(tmpdir(), "tt-signal-"));
  const bin = join(dir, "claude");
  writeFileSync(bin, `#!/bin/sh\n${body}\n`);
  chmodSync(bin, 0o755);
  const store = new Store(join(dir, "t.db"));
  const cfg = { worktreeDir: join(dir, "wt"), fallbackCwd: tmpdir(), dbPath: join(dir, "t.db"), maxSessions: 3, maxPerGoal: 2, claudeBin: bin, extraArgs: [], codexBin: bin, codexArgs: [] };
  return { store, mgr: new SessionManager(store, cfg, () => {}) };
};

describe("schedule signal", () => {
  it("launches a dependent as soon as the session of the task it waits on exits", async () => {
    const { store, mgr } = setup("sleep 1");
    const first = store.create("human:a", { title: "first", status: "todo" });
    const second = store.create("human:a", { title: "second", status: "todo", depends_on: [first.id] });
    expect(mgr.schedule().map((s) => s.task_id)).toEqual([first.id]);
    expect(store.sessionsForTask(second.id)).toEqual([]);
    const session = store.sessionsForTask(first.id)[0]!;
    store.claim(session.actor, first.id);
    store.setStatus(session.actor, first.id, "done");
    await until(() => store.getSession(session.id).status === "exited");
    await new Promise((r) => setImmediate(r));
    expect(store.sessionsForTask(second.id)).toHaveLength(1);
    expect(store.events(second.id).some((e) => e.body === `scheduled because ${first.id} finished`)).toBe(true);
    mgr.stopAll();
  });

  it("starts a Todo parent once its last child reports done", async () => {
    const { store, mgr } = setup("sleep 1");
    const parent = store.create("human:a", { title: "goal", status: "todo" });
    const child = store.create("human:a", { title: "child", status: "todo", parent_id: parent.id });
    expect(mgr.schedule().map((s) => s.task_id)).toEqual([child.id]);
    const session = store.sessionsForTask(child.id)[0]!;
    store.claim(session.actor, child.id);
    store.setStatus(session.actor, child.id, "done");
    await until(() => store.getSession(session.id).status === "exited");
    await new Promise((r) => setImmediate(r));
    expect(store.sessionsForTask(parent.id)).toHaveLength(1);
    mgr.stopAll();
  });
});
