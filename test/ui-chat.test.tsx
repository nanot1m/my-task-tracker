import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import type { UiTask } from "../src/ui/board.js";
import { Mutations } from "../src/ui/actions.js";
import { Api } from "../src/ui/client.js";
import { applyPlannerEvent, clampScroll, conversationLines, EMPTY_PLANNER, inline, markdown, plannerLines, pollLines, toggleVote, wrap } from "../src/ui/chat.js";

test("inline markdown becomes styled spans", () => {
  expect(inline("plain")).toEqual([{ text: "plain" }]);
  expect(inline("a **bold** and *em* with `code`")).toEqual([
    { text: "a " }, { text: "bold", bold: true }, { text: " and " }, { text: "em", italic: true }, { text: " with " }, { text: "code", code: true },
  ]);
  expect(inline("see [docs](https://x.y)")).toEqual([{ text: "see " }, { text: "docs" }, { text: " (https://x.y)", italic: true }]);
  expect(inline("2 * 3 * 4")).toEqual([{ text: "2 * 3 * 4" }]);
});

test("block markdown renders headers, bullets, quotes and fences as plain lines", () => {
  const lines = markdown("# Title\n- one\n  - two\n> quoted\n```\nraw **x**\n```\n---\ntext", "agent");
  expect(lines.map((l) => l.spans.map((s) => s.text).join(""))).toEqual(["Title", "• one", "  • two", "│ quoted", "raw **x**", "────", "text"]);
  expect(lines[0]!.spans[0]!.bold).toBe(true);
  expect(lines[4]!.spans[0]!.code).toBe(true);
});

test("wrap breaks on spaces, hard-breaks long words and indents continuations", () => {
  const rows = wrap({ spans: [{ text: "you: ", bold: true }, { text: "hello wide world" }], tone: "user" }, 10, 2);
  expect(rows.map((r) => r.spans.map((s) => s.text).join(""))).toEqual(["you: hello", "  wide", "  world"]);
  expect(rows[0]!.spans[0]).toEqual({ text: "you: ", bold: true });
  expect(wrap({ spans: [{ text: "abcdefghij" }], tone: "agent" }, 4).map((r) => r.spans.map((s) => s.text).join(""))).toEqual(["abcd", "efgh", "ij"]);
  expect(wrap({ spans: [{ text: "short" }], tone: "agent" }, 10)).toHaveLength(1);
});

test("planner events reduce into history, queue and busy flag", () => {
  let s = applyPlannerEvent(EMPTY_PLANNER, { type: "queued", id: "q1", text: "later" });
  expect(s.queue).toHaveLength(1);
  s = applyPlannerEvent(s, { type: "user", id: "q1", text: "later" });
  expect(s.queue).toHaveLength(0);
  expect(s.busy).toBe(true);
  s = applyPlannerEvent(s, { type: "tool", name: "create_task", input: { title: "T" } });
  s = applyPlannerEvent(s, { type: "text", text: "Created **#a1**", planner: { agent: "claude", model: "", access: "default" } });
  s = applyPlannerEvent(s, { type: "done" });
  expect(s.busy).toBe(false);
  const text = plannerLines(s).map((l) => l.spans.map((x) => x.text).join(""));
  expect(text).toEqual(["you: later", "  ⚙ create_task: T", "claude: Created #a1"]);
  expect(plannerLines({ ...s, busy: true, queue: [{ id: "x", text: "next" }] }).map((l) => l.tone)).toEqual(["user", "tool", "agent", "queued", "system"]);
});

const poll = { id: "p1", task_id: "t", actor: "agent:x", question: "Which?", options: ["A", "B"], multi: false, status: "open" as const,
  votes: [{ voter: "human:a", option: 1 }], result: null, created_at: "", closed_at: null };

test("polls and conversation items become lines; votes toggle", () => {
  expect(pollLines(poll, [1]).map((l) => l.spans.map((x) => x.text).join(""))).toEqual(["⊞ Which?  (open)", "  1. A  0", "  2. B  1 ✓ you"]);
  expect(toggleVote(poll, [], 1)).toEqual([1]);
  expect(toggleVote({ multi: true }, [0], 1)).toEqual([0, 1]);
  expect(toggleVote({ multi: true }, [0, 1], 0)).toEqual([1]);
  const lines = conversationLines([
    { role: "system", text: "Claude Code session s1 running", at: "", actor: "human:a" },
    { role: "user", text: "do it", at: "", actor: "human:bob" },
    { role: "tool", text: "Bash ls", at: "", actor: "agent:x" },
    { role: "agent", text: "done\nmore", at: "", actor: "agent:x" },
    { role: "queued", text: "then this", at: "", actor: "human:bob" },
    { role: "agent", text: "Which?", at: "", actor: "agent:x", poll },
  ]);
  expect(lines.map((l) => l.spans.map((x) => x.text).join(""))).toEqual([
    "· Claude Code session s1 running", "@bob: do it", "  ⚙ Bash ls", "⚙ x: done", "  more", "queued: then this", "⊞ Which?  (open)", "  1. A  0", "  2. B  1",
  ]);
  expect(clampScroll(50, 10, 4)).toBe(6);
  expect(clampScroll(-1, 10, 4)).toBe(0);
  expect(clampScroll(3, 2, 4)).toBe(0);
});

const task = (id: string, fields: Partial<UiTask> = {}): UiTask => ({
  id, title: `Task ${id}`, description: "", status: "in_progress", project_id: "p", parent_id: null, depth: 0, created_by: "human:a", assignee: "agent:x",
  last_update: null, created_at: "2026-12-18T10:00:00.000Z", updated_at: "2026-12-18T10:00:00.000Z",
  artifacts: [], merge: null, question: null, poll: null, session: null, conflict_resolution: null, waiting: false, pickup: null, ...fields,
});

class FakeStdout extends EventEmitter {
  frames: string[] = [];
  columns = 160;
  rows = 30;
  isTTY = true;
  write = (s: string) => { this.frames.push(s); return true; };
  get last() { return this.frames.at(-1) ?? ""; }
}
class FakeStdin extends EventEmitter {
  isTTY = true;
  private queue: string[] = [];
  setRawMode() {}
  setEncoding() {}
  resume() {}
  pause() {}
  ref() {}
  unref() {}
  read() { return this.queue.shift() ?? null; }
  type(s: string) { this.queue.push(s); this.emit("readable"); }
}

const sse = (frames: string[], push?: (send: (f: string) => void) => void) => new Response(new ReadableStream<Uint8Array>({
  start(c) {
    const send = (f: string) => c.enqueue(new TextEncoder().encode(`data: ${f}\n\n`));
    for (const f of frames) send(f);
    push?.(send);
  },
}), { headers: { "content-type": "text/event-stream" } });

test("task chat sends, answers, votes, tails logs and the planner chat streams", async () => {
  const { render } = await import("ink");
  const React = await import("react");
  const { App } = await import("../src/ui/App.js");
  const session = { id: "s1", task_id: "t1", agent: "claude", status: "running" } as never;
  const tasks = [
    task("t1", { title: "Build thing", session }),
    task("t2", { title: "Blocked one", status: "blocked", question: "Which colour?" }),
    task("t3", { title: "Poll one", poll }),
  ];
  const posts: { url: string; body: unknown }[] = [];
  let pushChat: ((f: string) => void) | null = null;
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url).replace("http://x", "");
    if (init?.method === "POST") {
      posts.push({ url: u, body: JSON.parse(String(init.body)) });
      if (u.endsWith("/message")) return Response.json({ queued: true });
      if (u.endsWith("/vote")) return Response.json({ ...poll, votes: [...poll.votes, { voter: "human:me", option: 0 }] });
      return Response.json({ ok: true });
    }
    if (u === "/api/projects") return Response.json([{ id: "p", name: "Alpha", path: "/a" }]);
    if (u === "/api/stream") return sse([JSON.stringify(tasks)]);
    if (u === "/api/tasks/t1/conversation") return Response.json([
      { role: "system", text: "Claude Code session s1 running", at: "", actor: "human:a" },
      { role: "agent", text: "Working on **it**", at: "", actor: "agent:x" },
    ]);
    if (u === "/api/tasks/t2/conversation") return Response.json([{ role: "agent", text: "Which colour?", at: "", actor: "agent:x" }]);
    if (u === "/api/tasks/t3/conversation") return Response.json([{ role: "agent", text: "Which?", at: "", actor: "agent:x", poll }]);
    if (u === "/api/tasks/t1/activity") return Response.json({ items: [], runs: [{ id: "s0", agent: "claude", status: "exited", started_at: "" }, { id: "s1", agent: "claude", status: "running", started_at: "" }] });
    if (u.startsWith("/api/sessions/s1/log")) return Response.json({ lines: [{ kind: "tool", text: "Bash ls" }, { kind: "text", text: "listing files" }], next: 2 });
    if (u.startsWith("/api/sessions/s0/log")) return Response.json({ lines: [{ kind: "result", text: "finished: success" }], next: 1 });
    if (u === "/api/projects/p/chat") return Response.json([{ type: "user", id: "u0", text: "hi" }, { type: "text", text: "Hello *there*", planner: { agent: "claude", model: "", access: "default" } }]);
    if (u === "/api/projects/p/chat/queue") return Response.json([]);
    if (u === "/api/projects/p/chat/planner") return Response.json({ agent: "claude", model: "", access: "default", busy: false });
    if (u === "/api/projects/p/chat/stream") return sse([], (send) => { pushChat = send; });
    throw new Error(`unexpected ${u}`);
  });
  const stdout = new FakeStdout();
  const stdin = new FakeStdin();
  const app = render(React.createElement(App, { api: new Api("http://x", fetchImpl as typeof fetch), mutations: new Mutations("http://x", fetchImpl as never) }), {
    stdout: stdout as never, stdin: stdin as never, debug: true, exitOnCtrlC: false, patchConsole: false,
  });
  const settle = () => new Promise((r) => setTimeout(r, 40));
  const plain = () => stdout.last.replace(/\u001b\[[0-9;]*m/g, "");
  await settle();
  expect(plain()).toContain("In progress (2)");

  stdin.type("l"); await settle();
  stdin.type("C"); await settle();
  expect(plain()).toContain("#t1 Build thing");
  expect(plain()).toContain("⚙ x: Working on it");
  expect(plain()).toContain("claude running");
  stdin.type("ship it"); await settle();
  expect(plain()).toContain("› ship it");
  stdin.type("\r"); await settle();
  expect(posts.at(-1)).toEqual({ url: "/api/tasks/t1/message", body: { message: "ship it" } });
  expect(plain()).toContain("queued · delivered when the agent finishes");
  stdin.type("\u001b"); await settle();
  expect(plain()).not.toContain("#t1 Build thing");

  stdin.type("L"); await settle();
  expect(plain()).toContain("log · #t1");
  expect(plain()).toContain("claude s1 · running · 2/2");
  expect(plain()).toContain("⚙ Bash ls");
  expect(plain()).toContain("listing files");
  stdin.type("["); await settle();
  expect(plain()).toContain("claude s0 · exited · 1/2");
  expect(plain()).toContain("finished: success");
  stdin.type("q"); await settle();

  stdin.type("j"); await settle();
  stdin.type("C"); await settle();
  expect(plain()).toContain("⊞ Which?  (open)");
  stdin.type("1"); await settle();
  expect(posts.at(-1)).toEqual({ url: "/api/polls/p1/vote", body: { options: [0] } });
  expect(plain()).toContain("1. A  1 ✓ you");
  stdin.type("\u001b"); await settle();

  stdin.type("l"); await settle(); stdin.type("l"); await settle();
  stdin.type("C"); await settle();
  expect(plain()).toContain("answer: Which colour?");
  stdin.type("blue"); await settle(); stdin.type("\r"); await settle();
  expect(posts.at(-1)).toEqual({ url: "/api/tasks/t2/answer", body: { message: "blue" } });
  expect(plain()).toContain("answered");
  stdin.type("\u001b"); await settle();

  stdin.type("O"); await settle();
  expect(plain()).toContain("planner · Alpha");
  expect(plain()).toContain("you: hi");
  expect(plain()).toContain("claude: Hello there");
  expect(plain()).toContain("live");
  stdin.type("plan it"); await settle(); stdin.type("\r"); await settle();
  expect(posts.at(-1)).toEqual({ url: "/api/projects/p/chat", body: { message: "plan it" } });
  pushChat!(JSON.stringify({ type: "user", id: "u1", text: "plan it" }));
  pushChat!(JSON.stringify({ type: "queued", id: "u2", text: "and this" }));
  await settle();
  expect(plain()).toContain("you: plan it");
  expect(plain()).toContain("queued: and this");
  expect(plain()).toContain("busy · 1 queued");
  expect(plain()).toContain("… thinking");
  pushChat!(JSON.stringify({ type: "text", text: "- first\n- second", planner: { agent: "claude", model: "", access: "default" } }));
  pushChat!(JSON.stringify({ type: "done" }));
  await settle();
  expect(plain()).toContain("claude: • first");
  expect(plain()).toContain("  • second");
  expect(plain()).not.toContain("… thinking");
  app.unmount();
});
