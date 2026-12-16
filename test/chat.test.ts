import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ChatManager, type ChatEvent } from "../src/chat.js";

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
  const chat = new ChatManager({ dir: join(dir, "chat"), dbPath: join(dir, "t.db"), cwd: dir, serverUrl: "http://x", claudeBin: bin, actor: "agent:test" });
  const events: ChatEvent[] = [];
  chat.subscribe((e) => events.push(e));
  return { chat, events };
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
