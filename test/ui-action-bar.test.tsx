import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import type { UiTask } from "../src/ui/board.js";
import { Api } from "../src/ui/client.js";
import { Mutations } from "../src/ui/actions.js";

const task = (id: string, fields: Partial<UiTask> = {}): UiTask => ({
  id, title: `Task ${id}`, description: "", status: "todo", project_id: "p", parent_id: null, depth: 0, created_by: "human:a", assignee: null,
  last_update: null, created_at: "2026-12-18T10:00:00.000Z", updated_at: "2026-12-18T10:00:00.000Z",
  artifacts: [], merge: null, question: null, poll: null, session: null, conflict_resolution: null, waiting: false, pickup: null, ...fields,
});

class FakeStdout extends EventEmitter {
  frames: string[] = [];
  columns = 120;
  rows = 40;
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

const stream = (frames: string[]) => new Response(new ReadableStream<Uint8Array>({
  start(c) { for (const f of frames) c.enqueue(new TextEncoder().encode(`data: ${f}\n\n`)); },
}), { headers: { "content-type": "text/event-stream" } });

test("help bar, confirmations, launch picker, create form and inline errors", async () => {
  const { render } = await import("ink");
  const React = await import("react");
  const { App } = await import("../src/ui/App.js");
  const tasks = [
    task("a1", { status: "backlog", title: "Parked idea" }),
    task("t1", { title: "Ship the TUI" }),
    task("r1", { status: "in_review", title: "Review me", assignee: "agent:x", artifacts: [{ label: null, url: "https://github.com/o/r/pull/75", pr: null }] }),
  ];
  const posts: { path: string; body: unknown }[] = [];
  let fail: string | null = null;
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url).replace("http://x", "");
    if (init?.method === "POST") {
      posts.push({ path: u, body: JSON.parse(String(init.body)) });
      if (fail) { const m = fail; fail = null; return Response.json({ error: m }, { status: 400 }); }
      return Response.json({ ok: true });
    }
    if (u === "/api/projects") return Response.json([{ id: "p", name: "Alpha", path: "/a" }, { id: "q", name: "Beta", path: "/b" }]);
    if (u === "/api/codex-models") return Response.json(["gpt-5-codex"]);
    if (u === "/api/stream") return stream([JSON.stringify(tasks)]);
    throw new Error(`unexpected ${u}`);
  });
  const stdout = new FakeStdout();
  const stdin = new FakeStdin();
  const app = render(React.createElement(App, { api: new Api("http://x", fetchImpl as typeof fetch), mutations: new Mutations("http://x", fetchImpl as never) }), {
    stdout: stdout as never, stdin: stdin as never, debug: true, exitOnCtrlC: false, patchConsole: false,
  });
  const settle = () => new Promise((r) => setTimeout(r, 30));
  const plain = () => stdout.last.replace(/\u001b\[[0-9;]*m/g, "");
  await settle();

  // Todo card: help bar lists its actions with keys.
  expect(plain()).toContain("R Run  m Back to backlog  t Take  d Done  x Cancel  D Delete  < Move left  > Move right");

  // Non-destructive actions fire immediately.
  stdin.type("t"); await settle();
  expect(posts.pop()).toEqual({ path: "/api/tasks/t1/claim", body: {} });
  stdin.type("m"); await settle();
  expect(posts.pop()).toEqual({ path: "/api/tasks/t1/status", body: { status: "backlog" } });
  stdin.type(">"); await settle();
  expect(posts.pop()).toEqual({ path: "/api/tasks/t1/move", body: { status: "in_progress", before: null } });

  // Destructive actions confirm first; any other key cancels.
  stdin.type("x"); await settle();
  expect(plain()).toContain('Cancel task t1 "Ship the TUI"? [y/N]');
  stdin.type("n"); await settle();
  expect(plain()).not.toContain("[y/N]");
  expect(posts).toHaveLength(0);
  stdin.type("x"); await settle(); stdin.type("y"); await settle();
  expect(posts.pop()).toEqual({ path: "/api/tasks/t1/status", body: { status: "cancelled" } });

  // Run opens the agent/model picker.
  stdin.type("R"); await settle();
  expect(plain()).toContain("agent: claude  model: default");
  stdin.type("m"); await settle();
  expect(plain()).toContain("model: claude-opus-5-5");
  stdin.type("a"); await settle(); stdin.type("m"); await settle();
  expect(plain()).toContain("agent: codex  model: gpt-5-codex");
  stdin.type("\r"); await settle();
  expect(posts.pop()).toEqual({ path: "/api/tasks/t1/launch", body: { agent: "codex", model: "gpt-5-codex" } });
  expect(plain()).not.toContain("agent:");

  // API errors show inline and clear on Esc.
  fail = "task t1 is already claimed";
  stdin.type("t"); await settle();
  expect(plain()).toContain("⚠ task t1 is already claimed");
  stdin.type("\u001b"); await settle();
  expect(plain()).not.toContain("⚠ task");
  posts.length = 0;

  // In review: merge confirms with the PR, Done warns about the unmerged PR, reorder keys appear for a lone card only when it has neighbours.
  stdin.type("l"); await settle(); stdin.type("l"); await settle();
  expect(plain()).toContain("M Merge PR");
  expect(plain()).not.toContain("K Reorder up");
  stdin.type("M"); await settle();
  expect(plain()).toContain("Squash-merge o/r/pull/75 and delete its branch? [y/N]");
  stdin.type("\r"); await settle();
  expect(posts.pop()).toEqual({ path: "/api/tasks/r1/merge", body: {} });
  stdin.type("d"); await settle();
  expect(plain()).toContain("Finish r1 without merging PR #75? The PR stays open. [y/N]");
  stdin.type("y"); await settle();
  expect(posts.pop()).toEqual({ path: "/api/tasks/r1/status", body: { status: "done" } });

  // Create a subtask: typing goes to the form, not to board keys; Enter saves.
  stdin.type("N"); await settle();
  expect(plain()).toContain("New subtask of #r1 in Alpha");
  stdin.type("qx"); await settle();
  expect(plain()).toContain("title: qx");
  stdin.type("\u007f"); await settle(); stdin.type("\t"); await settle();
  stdin.type("why"); await settle(); stdin.type("\u001b\r"); await settle(); stdin.type("more"); await settle();
  expect(plain()).toContain("title: q");
  expect(plain()).toContain("desc:  why");
  stdin.type("\u0012"); await settle();
  expect(plain()).toContain("→ Todo");
  stdin.type("\r"); await settle();
  expect(posts.pop()).toEqual({ path: "/api/tasks", body: { title: "q", description: "why\nmore", parent_id: "r1", status: "todo" } });
  expect(plain()).not.toContain("New subtask of");

  // Create a root task: ^P cycles the project; an empty title is rejected inline.
  stdin.type("n"); await settle();
  expect(plain()).toContain("│ New task  ");
  stdin.type("\r"); await settle();
  expect(plain()).toContain("⚠ Enter a title.");
  stdin.type("x"); await settle(); stdin.type("\r"); await settle();
  expect(plain()).toContain("⚠ Pick a project.");
  stdin.type("\u0010"); await settle(); stdin.type("Root"); await settle();
  expect(plain()).toContain("New task in Alpha");
  stdin.type("\r"); await settle();
  expect(posts.pop()).toEqual({ path: "/api/tasks", body: { title: "xRoot", project: "p", status: "backlog" } });
  stdin.type("\u001b"); await settle();
  app.unmount();
});
