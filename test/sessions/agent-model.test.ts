import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Store } from "../../src/store.js";
import { SessionManager } from "../../src/sessions/index.js";
import { handleApi } from "../../src/routes/index.js";
import type { AppContext } from "../../src/routes/context.js";

vi.setConfig({ testTimeout: 30_000 });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await wait(25);
  expect(cond()).toBe(true);
};

const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), "tt-agent-model-"));
  const fake = (name: string) => {
    const bin = join(dir, name);
    writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > ${join(dir, name + ".args")}\n`);
    chmodSync(bin, 0o755);
    return bin;
  };
  const store = new Store(join(dir, "t.db"));
  const cfg = { worktreeDir: join(dir, "wt"), fallbackCwd: tmpdir(), dbPath: join(dir, "t.db"), maxSessions: 3, maxPerGoal: 3, claudeBin: fake("claude"), extraArgs: [], codexBin: fake("codex"), codexArgs: [] };
  return { dir, store, mgr: new SessionManager(store, cfg, () => {}) };
};

describe("per-task agent and model", () => {
  it("children inherit the parent's selection unless they chose their own", () => {
    const s = new Store(":memory:");
    const goal = s.create("human:a", { title: "goal" });
    const kid = s.create("human:a", { title: "kid", parent_id: goal.id });
    const grand = s.create("human:a", { title: "grand", parent_id: kid.id });
    expect(s.agentModel(s.get(grand.id))).toEqual({ agent: null, model: null });
    s.setAgentModel("human:a", goal.id, "codex", "gpt-5.5");
    expect(s.agentModel(s.get(kid.id))).toEqual({ agent: "codex", model: "gpt-5.5" });
    expect(s.agentModel(s.get(grand.id))).toEqual({ agent: "codex", model: "gpt-5.5" });
    expect(s.board().find((t) => t.id === grand.id)).toMatchObject({ agent: null, agent_effective: "codex", model_effective: "gpt-5.5" });

    s.setAgentModel("human:a", kid.id, "claude", "claude-haiku-5-5");
    expect(s.agentModel(s.get(kid.id))).toEqual({ agent: "claude", model: "claude-haiku-5-5" });
    expect(s.agentModel(s.get(grand.id))).toEqual({ agent: "claude", model: "claude-haiku-5-5" });

    s.setAgentModel("human:a", goal.id, "claude", "claude-opus-5-5", true);
    expect(s.get(kid.id).agent).toBeNull();
    expect(s.agentModel(s.get(grand.id))).toEqual({ agent: "claude", model: "claude-opus-5-5" });
    expect(s.events(goal.id).at(-1)!.body).toBe("agent claude · claude-opus-5-5 for all subtasks");

    s.setAgentModel("human:a", goal.id, null, null);
    expect(s.agentModel(s.get(grand.id))).toEqual({ agent: null, model: null });
    expect(s.create("human:a", { title: "picked", agent: "codex", model: "gpt-5.5" })).toMatchObject({ agent: "codex", model: "gpt-5.5" });
  });

  it("automatic pickup and child-first scheduling launch with the task's effective selection", async () => {
    const { dir, store, mgr } = setup();
    const goal = store.create("human:a", { title: "goal" });
    const inherits = store.create("human:a", { title: "inherits", parent_id: goal.id, status: "todo" });
    const own = store.create("human:a", { title: "own", parent_id: goal.id, status: "todo" });
    store.setAgentModel("human:a", goal.id, "codex", "gpt-5.5");
    store.setAgentModel("human:a", own.id, "claude", "claude-opus-5-5");
    mgr.run("human:a", goal.id);
    await until(() => store.sessionsForTask(inherits.id).length > 0 && store.sessionsForTask(own.id).length > 0);
    expect(store.sessionsForTask(inherits.id)[0]).toMatchObject({ agent: "codex", model: "gpt-5.5" });
    expect(store.sessionsForTask(own.id)[0]).toMatchObject({ agent: "claude", model: "claude-opus-5-5" });
    await until(() => store.activeSessions().length === 0);
    expect(readFileSync(join(dir, "codex.args"), "utf8")).toContain("-m\ngpt-5.5\n");
    expect(readFileSync(join(dir, "claude.args"), "utf8")).toContain("--model\nclaude-opus-5-5\n");

    const alone = store.create("human:a", { title: "alone", status: "todo", agent: "codex" });
    expect(mgr.schedule().map((s) => s.task_id)).toEqual([alone.id]);
    expect(store.sessionsForTask(alone.id)[0]).toMatchObject({ agent: "codex", model: null });

    const explicit = store.create("human:a", { title: "explicit", agent: "codex", model: "gpt-5.5" });
    const s = mgr.launch(explicit.id, { agent: "claude" });
    expect(s).toMatchObject({ agent: "claude", model: null });
    await until(() => store.activeSessions().length === 0);
  });
});

it("accepts Codex with the default model over the API and launches the Codex CLI without -m", async () => {
  const { dir, store, mgr } = setup();
  const ctx = { store, sessions: mgr, actor: "human:a", prStatus: { refreshTask: () => {} } } as unknown as AppContext;
  const server = createServer((req, res) => handleApi(ctx, req, res, new URL(req.url!, "http://x").pathname).catch((e) => { res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ error: e.message })); }));
  const url = await new Promise<string>((ok) => server.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(server.address() as { port: number }).port}`)));
  const post = (path: string, body: object) => fetch(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const t = store.create("human:a", { title: "backlog" });
    for (const model of ["", null, undefined]) {
      const r = await post(`/api/tasks/${t.id}/agent-model`, { agent: "codex", model, subtasks: false });
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ agent: "codex", model: null, agent_effective: "codex", model_effective: null });
    }
    const bad = await post(`/api/tasks/${t.id}/agent-model`, { agent: "codex", model: "bad model" });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe('invalid model id "bad model"');
    expect(store.get(t.id)).toMatchObject({ agent: "codex", model: null });

    store.setStatus("human:a", t.id, "todo");
    expect(mgr.schedule().map((s) => s.task_id)).toEqual([t.id]);
    expect(store.sessionsForTask(t.id)[0]).toMatchObject({ agent: "codex", model: null });
    await until(() => store.activeSessions().length === 0);
    expect(readFileSync(join(dir, "codex.args"), "utf8")).not.toContain("-m\n");

    const other = store.create("human:a", { title: "run", agent: "codex" });
    expect((await post(`/api/tasks/${other.id}/launch`, {})).status).toBe(200);
    await until(() => store.sessionsForTask(other.id).length > 0);
    expect(store.sessionsForTask(other.id)[0]).toMatchObject({ agent: "codex", model: null });
    await until(() => store.activeSessions().length === 0);
  } finally { server.close(); }
});
