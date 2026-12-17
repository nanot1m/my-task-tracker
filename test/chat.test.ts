import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ChatHub, type ChatEvent } from "../src/chat.js";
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
  const hub = new ChatHub({ dir: join(dir, "chat"), dbPath: join(dir, "t.db"), cwd: dir, serverUrl: "http://x", claudeBin: bin, actor: "agent:test" }, store);
  const a = store.addProject("alpha", "/tmp/alpha");
  const b = store.addProject("beta", "/tmp/beta");
  const chat = hub.for(a.id);
  const events: ChatEvent[] = [];
  chat.subscribe((e) => events.push(e));
  return { dir, store, hub, a, b, chat, events };
};

describe("ChatManager queue", () => {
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
