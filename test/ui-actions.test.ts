import { expect, test } from "vitest";
import type { BoardTask, Project } from "../src/store.js";
import {
  ACTIONS, ApiError, Mutations, actionForKey, availableActions, confirmMessage, cycleAgent, cycleModel, cycleProject,
  emptyForm, helpBar, movingWith, perform, reorderTarget, submitForm, type Fetch,
} from "../src/ui/actions.js";

const task = (over: Partial<BoardTask> = {}): BoardTask => ({
  id: "t1", title: "Task", description: "", status: "backlog", project_id: "p1", parent_id: null, depth: 0, created_by: "human:me",
  assignee: null, last_update: null, position: 1, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
  artifacts: [], merge: null, question: null, poll: null, session: null, conflict_resolution: null, ...over,
});
const session = (status: "running" | "paused" | "exited") => ({
  id: "s1", task_id: "t1", parent_id: null, agent: "claude" as const, model: null, conversation_id: null, actor: "human:me", pid: 1,
  status, cwd: "/", exit_code: null, exit_reason: null, started_at: "2026-01-01T00:00:00Z", ended_at: null,
});
const pr = (state: "open" | "merged" | "closed", conflicts = false) => ({
  label: null, url: "https://github.com/o/r/pull/7", conflicts,
  pr: { state, checks: { state: "none" as const, total: 0, pending: 0, failed: 0 }, review: "none" as const, mergeability: "clean" as const, error: null, fetched_at: "2026-01-01T00:00:00Z" },
});

const fakeApi = () => {
  const calls: { path: string; body: unknown }[] = [];
  let fail: string | null = null;
  const fetchImpl: Fetch = async (url, init) => {
    calls.push({ path: url.replace("http://x", ""), body: init?.body ? JSON.parse(init.body) : undefined });
    const ok = fail === null;
    return { ok, status: ok ? 200 : 400, statusText: "Bad Request", json: async () => (ok ? { ok: true } : { error: fail }), text: async () => "" };
  };
  return { api: new Mutations("http://x", fetchImpl), calls, setFail: (m: string) => { fail = m; } };
};

test("backlog card offers run, ready, take, done, cancel and new/subtask", () => {
  const ids = availableActions(task());
  expect(ids).toEqual(expect.arrayContaining(["new", "subtask", "run", "ready", "take", "done", "cancel", "right"]));
  expect(ids).not.toContain("left");
  expect(ids).not.toContain("stop");
  expect(ids).not.toContain("merge");
});

test("help bar counts the subtasks a parent carries between Backlog and Todo", () => {
  const all = [task(), task({ id: "c1", parent_id: "t1" }), task({ id: "c2", parent_id: "t1", assignee: "human:me" }), task({ id: "c3", parent_id: "t1", status: "todo" }), task({ id: "g", parent_id: "c1" })];
  expect(movingWith(task(), all).map((c) => c.id)).toEqual(["c1", "g"]);
  expect(helpBar(availableActions(task()), 2)).toContain("m Ready (+2 subtasks)");
  expect(helpBar(availableActions(task({ status: "todo" })), 1)).toContain("m Back to backlog (+1)");
  expect(movingWith(task({ status: "in_progress" }), all)).toEqual([]);
});

test("todo card held by a person cannot go back to backlog and is not takeable", () => {
  const ids = availableActions(task({ status: "todo", assignee: "human:me" }));
  expect(ids).not.toContain("backlog");
  expect(ids).not.toContain("take");
  expect(ids).toContain("unassign");
});

test("live session offers stop but not run, unassign or ready toggles", () => {
  const ids = availableActions(task({ status: "in_progress", assignee: "agent:a", session: session("running") }));
  expect(ids).toContain("stop");
  expect(ids).not.toContain("run");
  expect(ids).not.toContain("unassign");
});

test("in review with an open PR offers merge and resolve when conflicted", () => {
  expect(availableActions(task({ status: "in_review", artifacts: [pr("open")] }))).toContain("merge");
  expect(availableActions(task({ status: "in_review", artifacts: [pr("merged")] }))).not.toContain("merge");
  expect(availableActions(task({ status: "in_review", artifacts: [pr("open", true)] }))).toContain("resolve");
});

test("done card offers reopen; resolve only when its PR has conflicts", () => {
  expect(availableActions(task({ status: "done" }))).toEqual(["new", "subtask", "reopen", "delete", "open"]);
  expect(availableActions(task({ status: "done", artifacts: [pr("open", true)] }))).toContain("resolve");
});

test("reorder actions depend on the position within the column", () => {
  const t = task();
  const col = { tasks: [task({ id: "a" }), t, task({ id: "c" })], index: 1 };
  expect(availableActions(t, col)).toEqual(expect.arrayContaining(["up", "down"]));
  expect(availableActions(t, { tasks: [t], index: 0 })).not.toContain("up");
  expect(reorderTarget(col, "up")).toBe("a");
  expect(reorderTarget(col, "down")).toBeNull();
  expect(reorderTarget({ tasks: [t, task({ id: "b" }), task({ id: "c" })], index: 0 }, "down")).toBe("c");
  expect(reorderTarget({ tasks: [t], index: 0 }, "down")).toBeUndefined();
});

test("help bar lists one entry per key in order and keys resolve to actions", () => {
  const ids = availableActions(task());
  expect(helpBar(ids)).toBe("n New task  N New subtask  R Run  m Ready  t Take  d Done  x Cancel  D Delete  > Move right  e Open in editor");
  expect(actionForKey("R", ids)).toBe("run");
  expect(actionForKey("m", availableActions(task({ status: "todo" })))).toBe("backlog");
  expect(actionForKey("M", ids)).toBeNull();
  expect(ACTIONS.ready.key).toBe(ACTIONS.backlog.key);
});

test("destructive actions ask for confirmation", () => {
  expect(confirmMessage("cancel", task())).toMatch(/Cancel task t1/);
  expect(confirmMessage("delete", task())).toMatch(/Delete task t1 .*cannot be undone/);
  expect(confirmMessage("stop", task({ session: session("running") }))).toMatch(/Stop the claude session/);
  expect(confirmMessage("merge", task({ artifacts: [pr("open")] }))).toBe("Squash-merge o/r/pull/7 and delete its branch?");
  expect(confirmMessage("done", task({ status: "in_review", artifacts: [pr("open")] }))).toMatch(/without merging PR #7/);
  expect(confirmMessage("right", task({ status: "blocked", artifacts: [pr("open")] }))).toBeNull();
  expect(confirmMessage("done", task({ status: "in_review", artifacts: [pr("merged")] }))).toBeNull();
  expect(confirmMessage("done", task())).toBeNull();
  expect(confirmMessage("run", task())).toBeNull();
});

test("perform hits the existing task endpoints", async () => {
  const { api, calls } = fakeApi();
  const t = task({ status: "in_review", artifacts: [pr("open")] });
  await perform(api, { action: "run", task: task(), launch: { agent: "codex", model: "gpt-5" } });
  await perform(api, { action: "run", task: task(), launch: { agent: "claude", model: "" } });
  await perform(api, { action: "resolve", task: task({ status: "done" }) });
  await perform(api, { action: "stop", task: t });
  await perform(api, { action: "take", task: t });
  await perform(api, { action: "unassign", task: t });
  await perform(api, { action: "ready", task: t });
  await perform(api, { action: "backlog", task: t });
  await perform(api, { action: "done", task: t });
  await perform(api, { action: "cancel", task: t });
  await perform(api, { action: "reopen", task: t });
  await perform(api, { action: "merge", task: t });
  await perform(api, { action: "left", task: t });
  await perform(api, { action: "right", task: t });
  await perform(api, { action: "right", task: task({ status: "blocked" }) });
  await perform(api, { action: "up", task: t, column: { tasks: [task({ id: "a" }), t], index: 1 } });
  await perform(api, { action: "down", task: t, column: { tasks: [t, task({ id: "b" })], index: 0 } });
  await perform(api, { action: "down", task: t, column: { tasks: [t], index: 0 } });
  await perform(api, { action: "open", task: t });
  expect(calls).toEqual([
    { path: "/api/tasks/t1/launch", body: { agent: "codex", model: "gpt-5" } },
    { path: "/api/tasks/t1/launch", body: { agent: "claude" } },
    { path: "/api/tasks/t1/resolve", body: { agent: "claude" } },
    { path: "/api/tasks/t1/stop", body: {} },
    { path: "/api/tasks/t1/claim", body: {} },
    { path: "/api/tasks/t1/unassign", body: {} },
    { path: "/api/tasks/t1/status", body: { status: "todo" } },
    { path: "/api/tasks/t1/status", body: { status: "backlog" } },
    { path: "/api/tasks/t1/status", body: { status: "done" } },
    { path: "/api/tasks/t1/status", body: { status: "cancelled" } },
    { path: "/api/tasks/t1/status", body: { status: "backlog" } },
    { path: "/api/tasks/t1/merge", body: {} },
    { path: "/api/tasks/t1/move", body: { status: "in_progress", before: null } },
    { path: "/api/tasks/t1/move", body: { status: "blocked", before: null } },
    { path: "/api/tasks/t1/status", body: { status: "done" } },
    { path: "/api/tasks/t1/move", body: { before: "a" } },
    { path: "/api/tasks/t1/move", body: { before: null } },
    { path: "/api/tasks/t1/open", body: {} },
  ]);
});

test("API errors surface the server message", async () => {
  const { api, setFail } = fakeApi();
  setFail("task t1 has no running session");
  await expect(perform(api, { action: "stop", task: task() })).rejects.toThrow(new ApiError("task t1 has no running session"));
  const broken = new Mutations("http://x", async () => { throw new Error("ECONNREFUSED"); });
  await expect(broken.task("t1", "claim")).rejects.toThrow("ECONNREFUSED");
});

test("agent and model picker cycles through defaults and codex models", () => {
  let c = { agent: "claude" as const, model: "" };
  c = cycleModel(c, ["gpt-5"]);
  expect(c.model).toBe("claude-opus-5-5");
  expect(cycleModel(c, [], -1).model).toBe("");
  const codex = cycleAgent(c);
  expect(codex).toEqual({ agent: "codex", model: "" });
  expect(cycleModel(codex, ["gpt-5"]).model).toBe("gpt-5");
  expect(cycleModel(codex, []).model).toBe("");
  expect(cycleAgent(codex).agent).toBe("claude");
});

test("create form submits title, description, parent and project", async () => {
  const projects: Project[] = [
    { id: "p1", name: "One", path: "/a", auto_merge: false, auto_resolve: false, codex_model: null, created_at: "" },
    { id: "p2", name: "Two", path: "/b", auto_merge: false, auto_resolve: false, codex_model: null, created_at: "" },
  ];
  const { api, calls } = fakeApi();
  await expect(submitForm(api, emptyForm(null, null), projects)).rejects.toThrow("Enter a title.");
  await expect(submitForm(api, { ...emptyForm(null, null), title: "x" }, projects)).rejects.toThrow("Pick a project.");
  let f = cycleProject({ ...emptyForm(null, projects[0]!), title: " New ", description: "desc ", ready: true }, projects);
  expect(f.project).toBe("p2");
  await submitForm(api, f, projects);
  f = { ...emptyForm(task({ project_id: "p1" }), null), title: "child" };
  expect(cycleProject(f, projects).project).toBe("p1");
  await submitForm(api, f, projects);
  expect(calls).toEqual([
    { path: "/api/tasks", body: { title: "New", description: "desc", project: "p2", status: "todo" } },
    { path: "/api/tasks", body: { title: "child", parent_id: "t1", status: "backlog" } },
  ]);
});
