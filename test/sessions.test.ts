import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Store, StoreError } from "../src/store.js";
import { SessionManager } from "../src/sessions.js";

const fakeClaude = (dir: string, body: string) => {
  const bin = join(dir, "claude");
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

const setup = (body: string, opts: Partial<{ maxSessions: number; maxPerGoal: number }> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "tt-sess-"));
  const store = new Store(join(dir, "t.db"));
  let changes = 0;
  const mgr = new SessionManager(store, {
    logDir: join(dir, "logs"), dbPath: join(dir, "t.db"), maxSessions: 3, maxPerGoal: 2,
    claudeBin: fakeClaude(dir, body), extraArgs: [], ...opts,
  }, () => changes++);
  return { dir, store, mgr, changes: () => changes };
};

describe("SessionManager", () => {
  it("launches, logs stdout, and marks exit", async () => {
    const { store, mgr, changes } = setup(`echo '{"type":"assistant","message":{"content":[{"type":"text","text":"hello"}]}}'; echo '{"type":"result","subtype":"success"}'; exit 0`);
    const t = store.create("human:a", { title: "x" });
    const s = mgr.launch(t.id, tmpdir());
    expect(s.status).toBe("running");
    await until(() => store.getSession(s.id).status === "exited");
    expect(store.getSession(s.id).exit_code).toBe(0);
    expect(mgr.log(s.id).lines).toEqual([{ kind: "text", text: "hello" }, { kind: "result", text: "finished: success" }]);
    expect(changes()).toBeGreaterThan(0);
    expect(store.events(t.id).map((e) => e.body)).toContain(`launched agent session ${s.id}`);
  });

  it("passes actor and mcp config to the child", async () => {
    const { dir, store, mgr } = setup("true");
    const argsFile = join(dir, "args.txt");
    fakeClaude(dir, `printf '%s\\n' "$TT_ACTOR" "$@" > ${argsFile}`);
    const t = store.create("human:a", { title: "x" });
    const s = mgr.launch(t.id, tmpdir());
    await until(() => store.getSession(s.id).status === "exited");
    const out = readFileSync(argsFile, "utf8");
    expect(out).toContain(`agent:${s.id}`);
    expect(out).toContain("--strict-mcp-config");
    expect(out).toContain(`"TT_ACTOR":"agent:${s.id}"`);
    expect(out).toContain(`claim_task for ${t.id}`);
  });

  it("notes an unfinished exit on the task", async () => {
    const { store, mgr } = setup(`exit 3`);
    const t = store.create("human:a", { title: "x" });
    const s = mgr.launch(t.id, tmpdir());
    store.claim(`agent:${s.id}`, t.id);
    await until(() => store.getSession(s.id).status === "exited");
    expect(store.get(t.id).last_update).toMatch(/exited with code 3/);
  });

  it("enforces caps and duplicate sessions", async () => {
    const { store, mgr } = setup(`sleep 5`, { maxSessions: 2, maxPerGoal: 1 });
    const g = store.create("human:a", { title: "g" });
    const c = store.create("human:a", { title: "c", parent_id: g.id });
    const other = store.create("human:a", { title: "o" });
    mgr.launch(g.id, tmpdir());
    expect(() => mgr.launch(g.id, tmpdir())).toThrow(/already has/);
    expect(() => mgr.launch(c.id, tmpdir())).toThrow(/per goal/);
    mgr.launch(other.id, tmpdir());
    const third = store.create("human:a", { title: "t" });
    expect(() => mgr.launch(third.id, tmpdir())).toThrow(/concurrent/);
    expect(() => mgr.launch(g.id, "/definitely/not/here")).toThrow(StoreError);
    expect(mgr.stopAll()).toBe(2);
    await until(() => store.activeSessions().length === 0);
  });

  it("pause and resume change status", async () => {
    const { store, mgr } = setup(`sleep 5`);
    const t = store.create("human:a", { title: "x" });
    const s = mgr.launch(t.id, tmpdir());
    await wait(100);
    expect(mgr.signal(s.id, "pause").status).toBe("paused");
    expect(mgr.signal(s.id, "resume").status).toBe("running");
    mgr.signal(s.id, "stop");
    await until(() => store.getSession(s.id).status === "exited");
  });

  it("marks orphaned sessions exited on startup", () => {
    const dir = mkdtempSync(join(tmpdir(), "tt-sess-"));
    const db = join(dir, "t.db");
    const store = new Store(db);
    const t = store.create("human:a", { title: "x" });
    const s = store.createSession(t.id, "/tmp");
    store.setSessionPid(s.id, 999999);
    new SessionManager(store, { logDir: join(dir, "logs"), dbPath: db, maxSessions: 1, maxPerGoal: 1, claudeBin: "true", extraArgs: [] }, () => {});
    expect(store.getSession(s.id).status).toBe("exited");
  });
});
