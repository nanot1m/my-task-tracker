import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import { ago, cycle, filterTasks, holder, move, prChip, scrollWindow, usesColor, type UiTask } from "../src/ui/board.js";
import { Api, parseSse, subscribe } from "../src/ui/client.js";
import { Mutations } from "../src/ui/actions.js";

const task = (id: string, fields: Partial<UiTask> = {}): UiTask => ({
  id, title: `Task ${id}`, description: "", status: "todo", project_id: "p", parent_id: null, depth: 0, created_by: "human:a", assignee: null,
  last_update: null, created_at: "2026-12-18T10:00:00.000Z", updated_at: "2026-12-18T10:00:00.000Z",
  artifacts: [], merge: null, question: null, poll: null, session: null, conflict_resolution: null, waiting: false, pickup: null, ...fields,
});

test("filters by project, status, assignee and text", () => {
  const tasks = [task("a"), task("b", { status: "done", assignee: "agent:x", project_id: "q" }), task("c", { title: "Fix login", assignee: "human:bob" })];
  expect(filterTasks(tasks, { query: "", status: "", assignee: "" }, null).map((t) => t.id)).toEqual(["a", "b", "c"]);
  expect(filterTasks(tasks, { query: "", status: "", assignee: "" }, "q").map((t) => t.id)).toEqual(["b"]);
  expect(filterTasks(tasks, { query: "", status: "done", assignee: "" }, null).map((t) => t.id)).toEqual(["b"]);
  expect(filterTasks(tasks, { query: "", status: "", assignee: "unassigned" }, null).map((t) => t.id)).toEqual(["a"]);
  expect(filterTasks(tasks, { query: "", status: "", assignee: "human:bob" }, null).map((t) => t.id)).toEqual(["c"]);
  expect(filterTasks(tasks, { query: "#c", status: "", assignee: "" }, null).map((t) => t.id)).toEqual(["c"]);
  expect(filterTasks(tasks, { query: "LOGIN", status: "", assignee: "" }, null).map((t) => t.id)).toEqual(["c"]);
});

test("pr chip summarises the latest pull request", () => {
  const pr = (fields: object) => ({ state: "open", checks: { state: "none", total: 0, pending: 0, failed: 0 }, review: "none", mergeability: "unknown", error: null, fetched_at: "2026-12-18T10:00:00.000Z", ...fields });
  expect(prChip(task("a"))).toBeNull();
  expect(prChip(task("a", { artifacts: [{ label: null, url: "https://github.com/o/r/pull/7", pr: null }] }))).toEqual({ label: "PR #7 …", tone: "muted" });
  expect(prChip(task("a", { artifacts: [{ label: null, url: "https://github.com/o/r/pull/7", pr: pr({ state: "merged" }) as never }] }))).toEqual({ label: "PR #7 Merged", tone: "ok" });
  expect(prChip(task("a", { artifacts: [
    { label: null, url: "https://github.com/o/r/pull/7", pr: pr({ state: "merged" }) as never },
    { label: null, url: "https://github.com/o/r/pull/9", pr: pr({ checks: { state: "failing", total: 3, pending: 0, failed: 1 }, review: "approved", mergeability: "conflicts" }) as never },
  ] }))).toEqual({ label: "PR #9 Open ✗1 approved conflict", tone: "danger" });
  expect(prChip(task("a", { artifacts: [{ label: null, url: "https://github.com/o/r/pull/9", pr: pr({ checks: { state: "passing", total: 3, pending: 0, failed: 0 }, review: "approved", mergeability: "clean" }) as never }] }))?.tone).toBe("ok");
});

test("holder, ago, cycle and color detection", () => {
  expect(holder(task("a"))).toBe("unassigned");
  expect(holder(task("a", { assignee: "human:bob" }))).toBe("@bob");
  expect(holder(task("a", { assignee: "agent:x", waiting: true }))).toBe("⚙ x · waiting for slot");
  expect(holder(task("a", { assignee: "agent:x", session: { status: "running", agent: "claude" } as never }))).toBe("⚙ x · claude running");
  const now = Date.parse("2026-12-18T12:00:00.000Z");
  expect(ago("2026-12-18T11:59:30.000Z", now)).toBe("30s");
  expect(ago("2026-12-18T11:30:00.000Z", now)).toBe("30m");
  expect(ago("2026-12-18T09:00:00.000Z", now)).toBe("3h");
  expect(ago("2026-12-10T12:00:00.000Z", now)).toBe("8d");
  expect(cycle([null, "a", "b"], "b")).toBeNull();
  expect(cycle([null, "a", "b"], null, -1)).toBe("b");
  expect(usesColor({})).toBe(true);
  expect(usesColor({ NO_COLOR: "1" })).toBe(false);
  expect(usesColor({ NO_COLOR: "" })).toBe(true);
});

test("cursor moves between columns and clamps rows; windows follow the focus", () => {
  const lengths = [3, 0, 5];
  expect(move({ col: 0, row: 2 }, "right", lengths)).toEqual({ col: 1, row: 0 });
  expect(move({ col: 1, row: 0 }, "right", lengths)).toEqual({ col: 2, row: 0 });
  expect(move({ col: 2, row: 4 }, "down", lengths)).toEqual({ col: 2, row: 4 });
  expect(move({ col: 2, row: 4 }, "left", lengths)).toEqual({ col: 1, row: 0 });
  expect(move({ col: 0, row: 0 }, "up", lengths)).toEqual({ col: 0, row: 0 });
  expect(move({ col: 0, row: 0 }, "left", [])).toEqual({ col: 0, row: 0 });
  expect(move({ col: 2, row: 9 }, "clamp", lengths)).toEqual({ col: 2, row: 4 });
  expect(move({ col: 0, row: 1 }, "clamp", lengths)).toEqual({ col: 0, row: 1 });
  expect(scrollWindow(6, 6, 5, 0)).toBe(0);
  expect(scrollWindow(6, 2, 0, 0)).toBe(0);
  expect(scrollWindow(6, 2, 2, 0)).toBe(1);
  expect(scrollWindow(6, 2, 5, 1)).toBe(4);
  expect(scrollWindow(6, 2, 1, 4)).toBe(1);
  expect(scrollWindow(3, 2, 0, 5)).toBe(0);
});

test("parseSse splits frames and keeps the partial tail", () => {
  expect(parseSse(": ok\n\ndata: [1]\n\ndata: [2,\ndata: 3]\n\ndata: [4")).toEqual({ frames: ["[1]", "[2,\n3]"], rest: "data: [4" });
  expect(parseSse("data: {}\r\n\r\n")).toEqual({ frames: ["{}"], rest: "" });
});

const sseResponse = (frames: string[], hold = false) => new Response(new ReadableStream<Uint8Array>({
  start(c) {
    for (const f of frames) c.enqueue(new TextEncoder().encode(`data: ${f}\n\n`));
    if (!hold) c.close();
  },
}), { headers: { "content-type": "text/event-stream" } });

test("subscribe goes live on SSE and reconnects when the stream ends", async () => {
  vi.useFakeTimers();
  const calls: string[] = [];
  const boards: unknown[] = [];
  const modes: string[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (init?.method === "DELETE") return Response.json({ deleted: [u.split("/").pop()] });
    calls.push(u);
    if (u.endsWith("/api/stream")) return calls.filter((c) => c.endsWith("/api/stream")).length === 1 ? sseResponse(['[{"id":"a"}]']) : sseResponse(['[{"id":"b"}]'], true);
    throw new Error(`unexpected ${u}`);
  });
  const sub = subscribe(new Api("http://x", fetchImpl as typeof fetch), { onBoard: (b) => boards.push(b), onMode: (m) => modes.push(m) });
  await vi.advanceTimersByTimeAsync(10);
  expect(boards).toEqual([[{ id: "a" }]]);
  await vi.advanceTimersByTimeAsync(1100);
  expect(boards).toEqual([[{ id: "a" }], [{ id: "b" }]]);
  expect(modes).toEqual(["live", "connecting", "live"]);
  sub.close();
  vi.useRealTimers();
});

test("subscribe falls back to polling when SSE is unavailable and recovers later", async () => {
  vi.useFakeTimers();
  let streamOk = false;
  const boards: unknown[] = [];
  const modes: string[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    if (u.endsWith("/api/stream")) return streamOk ? sseResponse(['[{"id":"live"}]'], true) : new Response("nope", { status: 404 });
    if (u.endsWith("/api/board")) return Response.json([{ id: "polled" }]);
    throw new Error(`unexpected ${u}`);
  });
  const sub = subscribe(new Api("http://x", fetchImpl as typeof fetch), { onBoard: (b) => boards.push(b), onMode: (m) => modes.push(m), pollMs: 100, retryMs: 1000 });
  await vi.advanceTimersByTimeAsync(10);
  expect(modes).toEqual(["polling"]);
  expect(boards).toEqual([[{ id: "polled" }]]);
  await vi.advanceTimersByTimeAsync(250);
  expect(boards.length).toBe(3);
  streamOk = true;
  await vi.advanceTimersByTimeAsync(800);
  expect(modes).toEqual(["polling", "live"]);
  expect(boards.at(-1)).toEqual([{ id: "live" }]);
  const polled = boards.length;
  await vi.advanceTimersByTimeAsync(500);
  expect(boards.length).toBe(polled);
  sub.close();
  vi.useRealTimers();
});

class FakeStdout extends EventEmitter {
  frames: string[] = [];
  columns = 120;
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

test("app renders columns, cards and a detail pane, and navigates with keys", async () => {
  const { render } = await import("ink");
  const React = await import("react");
  const { App } = await import("../src/ui/App.js");
  const tasks = [
    task("a1", { status: "backlog", title: "Parked idea" }),
    task("t1", { title: "Ship the TUI", assignee: "agent:6a6dc1", last_update: "writing tests", artifacts: [{ label: null, url: "https://github.com/o/r/pull/75", pr: null }] }),
    task("t2", { title: "Child card", parent_id: "t1" }),
    task("d1", { status: "done", title: "Old work", project_id: "q" }),
  ];
  const fetchImpl = vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    if (u.endsWith("/api/projects")) return Response.json([{ id: "p", name: "Alpha", path: "/a" }, { id: "q", name: "Beta", path: "/b" }]);
    if (u.endsWith("/api/stream")) return sseResponse([JSON.stringify(tasks)], true);
    if (u.endsWith("/api/codex-models")) return Response.json([]);
    if (u.endsWith("/api/tasks/t1")) return Response.json({ ...tasks[1], events: [
      { id: 1, task_id: "t1", actor: "human:bob", kind: "created", body: "Ship the TUI", created_at: "2026-12-18T10:00:00.000Z" },
      { id: 2, task_id: "t1", actor: "agent:6a6dc1", kind: "update", body: "writing tests", created_at: "2026-12-18T10:05:00.000Z" },
    ] });
    throw new Error(`unexpected ${u}`);
  });
  const stdout = new FakeStdout();
  const stdin = new FakeStdin();
  const app = render(React.createElement(App, { api: new Api("http://x", fetchImpl as typeof fetch), mutations: new Mutations("http://x", fetchImpl as never) }), {
    stdout: stdout as never, stdin: stdin as never, debug: true, exitOnCtrlC: false, patchConsole: false,
  });
  const settle = () => new Promise((r) => setTimeout(r, 30));
  await settle();
  const plain = () => stdout.last.replace(/\u001b\[[0-9;]*m/g, "");
  expect(plain()).toContain("Backlog (1)");
  expect(plain()).toContain("Todo (2)");
  expect(plain()).toContain("Ship the TUI");
  expect(plain()).toContain("↑ #t1 Ship the TUI");
  expect(plain()).toContain("PR #75 …");
  expect(plain()).toContain("↳ writing tests");
  expect(plain()).toContain("live");

  stdin.type("p"); await settle();
  expect(plain()).toContain("Alpha");
  expect(plain()).not.toContain("Old work");
  stdin.type("P"); await settle();
  expect(plain()).toContain("All projects");

  stdin.type("/"); await settle(); stdin.type("child"); await settle();
  expect(plain()).toContain("/child");
  expect(plain()).toContain("Todo (1)");
  stdin.type("\u001b"); await settle();
  expect(plain()).toContain("Todo (2)");

  stdin.type("\r"); await settle();
  expect(plain()).toContain("timeline");
  expect(plain()).toContain("@bob created Ship the TUI");
  expect(plain()).toContain("⚙6a6dc1 update writing tests");
  stdin.type("\u001b"); await settle();
  expect(plain()).not.toContain("timeline");

  stdin.type("D"); await settle();
  expect(plain()).toContain("Delete task t1");
  stdin.type("n"); await settle();
  expect(plain()).not.toContain("Delete task t1");
  expect(fetchImpl).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: "DELETE" }));
  stdin.type("D"); await settle(); stdin.type("y"); await settle();
  expect(fetchImpl).toHaveBeenCalledWith("http://x/api/tasks/t1", expect.objectContaining({ method: "DELETE" }));

  stdout.columns = 50;
  stdout.emit("resize"); await settle();
  expect(plain()).toContain("Todo (2)");
  expect(plain()).not.toContain("Backlog (1)");
  stdin.type("h"); await settle();
  expect(plain()).toContain("Backlog (1)");
  expect(plain()).not.toContain("Todo (2)");
  app.unmount();
});
