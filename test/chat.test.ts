import { readFileSync, mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as config from "../src/config.js";
import { describe, expect, it, vi } from "vitest";
import { ChatHub, type ChatEvent } from "../src/chat.js";
import { ACCESS_MODES } from "../src/store.js";
import { Store } from "../src/store.js";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await wait(25);
  expect(cond()).toBe(true);
};

const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), "tt-chat-"));
  const bin = join(dir, "claude");
  writeFileSync(bin, `#!/bin/sh\nmsg=$(cat | head -c 400)\nsleep 0.3\necho "{\\"type\\":\\"assistant\\",\\"message\\":{\\"content\\":[{\\"type\\":\\"text\\",\\"text\\":\\"reply\\"}]}}"\necho '{"type":"result","subtype":"success"}'\n`);
  chmodSync(bin, 0o755);
  const store = new Store(":memory:");
  const hub = new ChatHub({ dir: join(dir, "chat"), dbPath: join(dir, "t.db"), cwd: dir, serverUrl: "http://x", codexBin: join(dir, "codex"), claudeBin: bin, actor: "agent:test" }, store);
  const a = store.addProject("alpha", "/tmp/alpha");
  const b = store.addProject("beta", "/tmp/beta");
  const chat = hub.for(a.id);
  const events: ChatEvent[] = [];
  chat.subscribe((e) => events.push(e));
  return { dir, store, hub, a, b, chat, events };
};

describe("ChatManager queue", () => {
  it("releases a stalled queue after synchronous planner setup failure", async () => {
    const { chat, events } = setup();
    chat.send("first");
    const mock = vi.spyOn(config, "mcpCommand").mockImplementationOnce(() => { throw new Error("missing loader"); });
    try {
      chat.send("fails");
      chat.send("retry");
      await until(() => events.filter(e => e.type === "done").length === 3);
      expect(events).toContainEqual({ type: "error", text: expect.stringContaining("missing loader") });
      expect(events.filter(e => e.type === "text")).toHaveLength(2);
      expect(chat.selection().busy).toBe(false);
      expect(chat.queued()).toEqual([]);
    } finally { mock.mockRestore(); }
  });

  it("queues messages while busy and delivers them in order", async () => {
    const { chat, events } = setup();
    expect(chat.send("one")).toEqual({ queued: false });
    const two = chat.send("two");
    const three = chat.send("three");
    expect(two.queued && three.queued).toBe(true);
    expect(chat.queued().map((q) => q.text)).toEqual(["two", "three"]);
    await until(() => events.filter((e) => e.type === "done").length === 3, 6000);
    expect(events.filter((e) => e.type === "user").map((e) => (e as { text: string }).text)).toEqual(["one", "two", "three"]);
    expect(chat.queued()).toEqual([]);
    expect(events.filter((e) => e.type === "unqueued").map((e) => (e as { id: string }).id)).toEqual([two.id, three.id]);
    expect(chat.history().some((e) => e.type === "queued" || e.type === "unqueued")).toBe(false);
  });

  it("keeps history, queue and session separate per project", async () => {
    const { store, hub, a, b, chat } = setup();
    const other = hub.for(b.id);
    const all: [string, ChatEvent][] = [];
    hub.subscribe((p, e) => all.push([p, e]));
    chat.send("for alpha");
    other.send("for beta");
    other.send("beta again");
    expect(chat.queued()).toEqual([]);
    expect(other.queued().map((q) => q.text)).toEqual(["beta again"]);
    await until(() => all.filter(([, e]) => e.type === "done").length === 3, 6000);
    expect(chat.history().filter((e) => e.type === "user").map((e) => (e as { text: string }).text)).toEqual(["for alpha"]);
    expect(other.history().filter((e) => e.type === "user").map((e) => (e as { text: string }).text)).toEqual(["for beta", "beta again"]);
    expect(all.filter(([p]) => p === a.id).some(([, e]) => e.type === "text")).toBe(true);
    expect(store.chatSession(a.id)?.session_id).not.toBe(store.chatSession(b.id)?.session_id);
    chat.reset();
    expect(chat.history()).toEqual([]);
    expect(other.history().length).toBeGreaterThan(0);
    expect(hub.for(a.id)).toBe(chat);
  });

  it("migrates the legacy global history to the project it was mostly about", () => {
    const { dir, store, hub, a, b } = setup();
    const chatDir = join(dir, "chat");
    const sid = "legacy-session";
    writeFileSync(join(chatDir, "current.json"), JSON.stringify({ sessionId: sid, started: true }));
    const lines = [
      { type: "user", text: "hi" },
      { type: "tool", name: "create_task", input: { project: "alpha", title: "x" } },
      { type: "tool", name: "create_task", input: { project: b.id, title: "y" } },
      { type: "tool", name: "list_tasks", input: { project: "beta" } },
      { type: "text", text: "done" },
    ];
    writeFileSync(join(chatDir, `${sid}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    expect(hub.migrateLegacy()).toEqual({ projectId: b.id, events: 5 });
    expect(store.chatSession(b.id)).toEqual({ session_id: sid, started: true });
    expect(hub.for(b.id).history()).toEqual(lines);
    expect(hub.for(a.id).history()).toEqual([]);
    expect(hub.migrateLegacy()).toBeNull();
  });

  it("delivers only the second of two queued messages when the first is removed", async () => {
    const { chat, events } = setup();
    chat.send("one");
    const two = chat.send("two");
    const three = chat.send("three");
    chat.remove(two.id!);
    await until(() => events.filter((e) => e.type === "done").length === 2, 6000);
    expect(chat.queued()).toEqual([]);
    expect(events.filter((e) => e.type === "user").map((e) => (e as { text: string }).text)).toEqual(["one", "three"]);
    expect(events.filter((e) => e.type === "unqueued").map((e) => (e as { id: string }).id)).toEqual([two.id, three.id]);
    expect(chat.history().some((e) => e.type === "user" && (e as { text: string }).text === "two")).toBe(false);
  });

  it("removes a queued message before delivery", async () => {
    const { chat, events } = setup();
    chat.send("one");
    const two = chat.send("two");
    chat.send("three");
    chat.remove(two.id!);
    expect(chat.queued().map((q) => q.text)).toEqual(["three"]);
    expect(() => chat.remove(two.id!)).toThrow(/no queued message/);
    await until(() => events.filter((e) => e.type === "done").length === 2, 6000);
    expect(events.filter((e) => e.type === "user").map((e) => (e as { text: string }).text)).toEqual(["one", "three"]);
  });
});

it("switches planner threads, keeps the transcript and resumes the persisted Codex thread", async () => {
  const { dir, store, hub, a, b, chat, events } = setup();
  const bin = join(dir, "codex");
  writeFileSync(bin, `#!/bin/sh
echo "$@" > args
cat > prompt
echo '{"type":"thread.started","thread_id":"thread-one"}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"next"}}'
echo '{"type":"turn.completed"}'
`, { mode: 0o755 });
  chat.send("first question");
  expect(() => chat.select("codex", "gpt-5.5")).toThrow("busy");
  await until(() => events.some(e => e.type === "done"));
  chat.select("codex", "gpt-5.5");
  expect(hub.for(b.id).selection().agent).toBe("claude");
  chat.send("continue");
  await until(() => !chat.selection().busy);
  expect(readFileSync(join(dir, "prompt"), "utf8")).toContain("first question");
  expect(readFileSync(join(dir, "args"), "utf8")).toContain("-m gpt-5.5");
  expect(chat.history().filter(e => e.type === "text")).toMatchObject([
    { planner: { agent: "claude" } }, { planner: { agent: "codex", model: "gpt-5.5" } },
  ]);
  const restored = new ChatHub({ dir, dbPath: ":memory:", cwd: dir, serverUrl: "http://x", actor: "agent:test", claudeBin: "claude", codexBin: bin }, store).for(a.id);
  restored.send("again");
  await until(() => !restored.selection().busy);
  expect(readFileSync(join(dir, "args"), "utf8")).toContain("resume");
  expect(readFileSync(join(dir, "args"), "utf8")).toContain("thread-one");
  expect(readFileSync(join(dir, "prompt"), "utf8")).not.toContain("first question");
  restored.reset();
  expect(restored.history()).toEqual([]);
  expect(restored.selection().model).toBe("gpt-5.5");
});

it("reports account rejection inline even on zero exit and never resumes that failed launch", async () => {
  const { dir, store, a, chat } = setup();
  writeFileSync(join(dir, "codex"), `#!/bin/sh
cat >/dev/null
echo '{"type":"turn.failed","error":{"message":"unsupported for this account"}}'
`, { mode: 0o755 });
  chat.select("codex", "gpt-5.5");
  chat.send("test");
  await until(() => !chat.selection().busy);
  expect(chat.history().at(-1)).toMatchObject({ type: "error", text: expect.stringContaining("unsupported for this account") });
  expect(store.chatSession(a.id)?.started).toBe(false);
});

it("persists board access per chat and starts a fresh thread on permission changes", async () => {
  const { dir, store, chat, hub, a, b } = setup();
  const bin = join(dir, "codex");
  writeFileSync(bin, `#!/bin/sh
echo "$@" > args
cat > prompt
echo '{"type":"thread.started","thread_id":"first"}'
echo '{"type":"turn.completed"}'
`, { mode: 0o755 });
  expect(chat.selection().access).toBe("manage");
  expect(() => chat.select("codex", "model", "invalid")).toThrow('invalid board access "invalid"; expected default, read, plan, manage, shell');
  chat.select("codex", "model", "plan");
  expect(hub.for(b.id).selection().access).toBe("manage");
  chat.send("plan");
  await until(() => !chat.selection().busy);
  const args = () => readFileSync(join(dir, "args"), "utf8");
  expect(args()).toContain('TT_BOARD_ACCESS="plan"');
  expect(args()).toContain('mcp_servers.tasks.default_tools_approval_mode="approve"');
  const restored = new ChatHub({ dir, dbPath: ":memory:", cwd: dir, serverUrl: "http://x", actor: "agent:test", claudeBin: "claude", codexBin: bin }, store).for(a.id);
  expect(restored.selection().access).toBe("plan");
  restored.select("codex", "model", "read");
  restored.send("read");
  await until(() => !restored.selection().busy);
  expect(args()).toContain('TT_BOARD_ACCESS="read"');
  expect(args()).not.toContain("resume");
  expect(args()).not.toContain("default_tools_approval_mode");
  expect(restored.select("claude", "").access).toBe("read");
});

it("switches Claude <-> Codex at every board access level and launches Codex with its default model", async () => {
  const { dir, chat, events } = setup();
  writeFileSync(join(dir, "codex"), `#!/bin/sh
echo "$@" > args
cat > prompt
echo '{"type":"thread.started","thread_id":"t"}'
echo '{"type":"item.completed","item":{"type":"mcp_tool_call","tool":"list_tasks","arguments":{}}}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"codex reply"}}'
echo '{"type":"turn.completed"}'
`, { mode: 0o755 });
  for (const access of ACCESS_MODES) {
    expect(chat.select("codex", "", access)).toMatchObject({ agent: "codex", model: "", access });
    expect(chat.select("claude", "", access)).toMatchObject({ agent: "claude", model: "", access });
    expect(chat.select("codex", "gpt-5.5", access)).toMatchObject({ agent: "codex", model: "gpt-5.5", access });
    expect(chat.select("claude", "claude-opus-5-5", access)).toMatchObject({ agent: "claude", model: "claude-opus-5-5", access });
  }
  expect(() => chat.select("gemini", "", "manage")).toThrow('invalid planner agent "gemini"; expected claude or codex');
  expect(() => chat.select("codex", "bad model", "manage")).toThrow('invalid planner model "bad model"');
  expect(() => chat.select("codex", 5, "manage")).toThrow("invalid planner model 5");
  chat.select("codex", "", "shell");
  chat.send("hello");
  await until(() => !chat.selection().busy);
  const args = readFileSync(join(dir, "args"), "utf8");
  expect(args).not.toContain("-m ");
  expect(args).toContain('TT_BOARD_ACCESS="shell"');
  expect(args).toContain('default_tools_approval_mode="approve"');
  expect(events).toContainEqual({ type: "tool", name: "list_tasks", input: {} });
  expect(events).toContainEqual({ type: "text", text: "codex reply", planner: { agent: "codex", model: "", access: "shell" } });
  expect(events.some(e => e.type === "error")).toBe(false);
});
