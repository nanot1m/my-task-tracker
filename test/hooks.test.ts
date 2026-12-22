import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Store } from "../src/store.js";
import { describeHook, hookErrors, validateHooks, type TaskHook } from "../src/hooks.js";
import { HookRunner, defaultShell, type HookDeps } from "../src/hooks/runner.js";
import { SessionManager } from "../src/sessions/index.js";
import { WorkflowRunner, type RunnerDeps } from "../src/workflow/runner.js";
import { workflowErrors, type WorkflowDocument } from "../src/workflow.js";

const human = "human:alice";

const setup = () => {
  const store = new Store(":memory:");
  const project = store.addProject("app", tmpdir());
  const deps = {
    moveTask: vi.fn<HookDeps["moveTask"]>((id, status, why) => { store.setStatus("system", id, status, why); }),
    messageAgent: vi.fn<HookDeps["messageAgent"]>(),
    launchTask: vi.fn<HookDeps["launchTask"]>(),
    runShell: vi.fn<HookDeps["runShell"]>(async () => ({ cwd: "/x", code: 0, signal: null, timedOut: false, stdout: "built\n", stderr: "" })),
    postChat: vi.fn<HookDeps["postChat"]>(),
    commentIssue: vi.fn<HookDeps["commentIssue"]>(async () => {}),
    commentJira: vi.fn<HookDeps["commentJira"]>(async () => "commented"),
    fetch: vi.fn<HookDeps["fetch"]>(async () => new Response(null, { status: 204 })),
  };
  const runner = new HookRunner(store, deps);
  const tick = () => Promise.all(runner.tick());
  const hookEvents = (id: string) => store.events(id).filter((e) => e.kind === "hook").map((e) => e.body);
  return { store, project, deps, runner, tick, hookEvents };
};

describe("hook validation", () => {
  it("rejects malformed hooks with one message per problem", () => {
    expect(hookErrors("x")).toEqual(["hooks must be an array"]);
    expect(hookErrors([{ on: "later", action: "move_task" }])).toEqual(["hooks[0]: on must be one of done, cancelled, failed", "hooks[0]: move_task needs a target task id"]);
    expect(hookErrors([{ on: "done", action: "dance" }])).toEqual(["hooks[0]: action must be one of move_task, message_agent, launch_task, run_shell, post_chat, webhook, comment_issue, comment_jira"]);
    expect(hookErrors([{ on: "done", action: "move_task", target: "a1", args: { status: "done" } }])).toEqual(["hooks[0]: move_task status must be todo or in_progress"]);
    expect(hookErrors([{ on: "done", action: "message_agent", target: "a1" }])).toEqual(["hooks[0]: message_agent needs args.message"]);
    expect(hookErrors([{ on: "done", action: "launch_task", target: "a1", args: { agent: "gpt" } }])).toEqual(["hooks[0]: agent must be claude or codex"]);
    expect(hookErrors([{ on: "done", action: "run_shell", args: { command: "ls", timeout_seconds: "0" } }])).toEqual(["hooks[0]: timeout_seconds must be 1..600"]);
    expect(hookErrors([{ on: "done", action: "run_shell" }])).toEqual(["hooks[0]: run_shell needs args.command"]);
    expect(hookErrors([{ on: "done", action: "post_chat", args: { message: " " } }])).toEqual(["hooks[0]: post_chat needs args.message"]);
    expect(hookErrors([{ on: "done", action: "webhook", target: "ftp://x" }])).toEqual(["hooks[0]: webhook needs an http(s) target URL"]);
    expect(hookErrors([{ on: "done", action: "webhook", target: "https://x", args: { n: 1 } }])).toEqual(["hooks[0]: args must map names to strings"]);
    expect(() => validateHooks([{ on: "done", action: "webhook" }])).toThrow(/invalid hooks: hooks\[0\]: webhook needs/);
  });

  it("normalises accepted hooks and describes them", () => {
    expect(validateHooks([{ on: "done", action: "move_task", target: " a1 ", args: {} }])).toEqual([{ on: "done", action: "move_task", target: "a1" }]);
    expect(describeHook({ on: "done", action: "move_task", target: "a1", args: { status: "in_progress" } })).toBe("move #a1 to in_progress");
    expect(describeHook({ on: "done", action: "run_shell", args: { command: "make" } })).toBe("run `make`");
    expect(describeHook({ on: "done", action: "launch_task", target: "b2", args: { agent: "codex" } })).toBe("launch #b2 with codex");
  });

  it("stores hooks on create and via setHooks, rejecting invalid ones", () => {
    const { store } = setup();
    const hooks: TaskHook[] = [{ on: "done", action: "post_chat", args: { message: "shipped" } }];
    const t = store.create(human, { title: "a", hooks });
    expect(store.get(t.id).hooks).toEqual(hooks);
    expect(store.create(human, { title: "b" }).hooks).toEqual([]);
    expect(() => store.create(human, { title: "c", hooks: [{ on: "done", action: "move_task" }] as TaskHook[] })).toThrow(/needs a target/);
    expect(store.setHooks(human, t.id, []).hooks).toEqual([]);
    expect(store.events(t.id).map((e) => e.body)).toContain("hooks cleared");
    store.setHooks(human, t.id, hooks);
    expect(store.events(t.id).at(-1)!.body).toBe("hooks: on done post_chat");
    expect(store.board().find((b) => b.id === t.id)!.hooks).toEqual(hooks);
  });
});

describe("HookRunner", () => {
  it("runs each action type when the task is done and logs the result", async () => {
    const { store, deps, tick, hookEvents } = setup();
    const other = store.create(human, { title: "next" });
    const t = store.create(human, { title: "main", hooks: [
      { on: "done", action: "move_task", target: other.id, args: { status: "in_progress" } },
      { on: "done", action: "message_agent", target: other.id, args: { message: "go" } },
      { on: "done", action: "launch_task", target: other.id, args: { agent: "codex", model: "gpt-5.5" } },
      { on: "done", action: "run_shell", args: { command: "npm run build", timeout_seconds: "30" } },
      { on: "done", action: "post_chat", args: { message: "shipped" } },
      { on: "done", action: "webhook", target: "https://example.test/hook" },
      { on: "cancelled", action: "post_chat", args: { message: "never" } },
    ] });
    await tick();
    expect(hookEvents(t.id)).toEqual([]);
    store.setStatus(human, t.id, "done");
    await tick();
    expect(deps.moveTask).toHaveBeenCalledWith(other.id, "in_progress", `#${t.id} done`);
    expect(store.get(other.id).status).toBe("in_progress");
    expect(deps.messageAgent).toHaveBeenCalledWith(other.id, "go");
    expect(deps.launchTask).toHaveBeenCalledWith(other.id, { agent: "codex", model: "gpt-5.5" });
    expect(deps.runShell).toHaveBeenCalledWith(expect.objectContaining({ id: t.id }), { command: "npm run build", cwd: undefined, timeoutMs: 30_000 });
    expect(deps.postChat).toHaveBeenCalledWith(expect.objectContaining({ id: t.id }), "shipped");
    const [url, init] = deps.fetch.mock.calls[0]!;
    expect(url).toBe("https://example.test/hook");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toMatchObject({ trigger: "done", task: { id: t.id, title: "main", status: "done" } });
    expect(hookEvents(t.id)).toEqual([
      `on done: move #${other.id} to in_progress · moved`,
      `on done: message agent of #${other.id} · sent`,
      `on done: launch #${other.id} with codex · launched`,
      "on done: run `npm run build` · exit 0\nbuilt",
      "on done: post to chat · posted",
      "on done: call https://example.test/hook · HTTP 204",
    ]);
  });

  it("fires exactly once per completion, and again after the task is reopened and closed", async () => {
    const { store, deps, tick, hookEvents } = setup();
    const t = store.create(human, { title: "a", hooks: [{ on: "done", action: "post_chat", args: { message: "x" } }, { on: "cancelled", action: "post_chat", args: { message: "y" } }] });
    store.setStatus(human, t.id, "done");
    const runs = [...new HookRunner(store, deps).tick(), ...new HookRunner(store, deps).tick()];
    await Promise.all(runs);
    await tick();
    expect(deps.postChat).toHaveBeenCalledTimes(1);
    store.setStatus(human, t.id, "todo");
    await tick();
    store.setStatus(human, t.id, "cancelled");
    await tick();
    await tick();
    expect(deps.postChat.mock.calls.map((c) => c[1])).toEqual(["x", "y"]);
    expect(hookEvents(t.id)).toHaveLength(2);
  });

  it("does not fire retroactively when hooks are added to a closed task", async () => {
    const { store, deps, tick } = setup();
    const t = store.create(human, { title: "a" });
    store.setStatus(human, t.id, "done");
    store.setHooks(human, t.id, [{ on: "done", action: "post_chat", args: { message: "x" } }]);
    await tick();
    expect(deps.postChat).not.toHaveBeenCalled();
  });

  it("records failures without touching the task and keeps running the remaining hooks", async () => {
    const { store, deps, tick, hookEvents } = setup();
    deps.fetch.mockResolvedValueOnce(new Response("nope", { status: 500 }));
    deps.runShell.mockResolvedValueOnce({ cwd: "/x", code: 1, signal: null, timedOut: false, stdout: "", stderr: "boom\n" });
    deps.messageAgent.mockImplementationOnce(() => { throw new Error("task gone"); });
    const t = store.create(human, { title: "a", hooks: [
      { on: "done", action: "webhook", target: "https://example.test/x" },
      { on: "done", action: "run_shell", args: { command: "false" } },
      { on: "done", action: "message_agent", target: "zzz", args: { message: "hi" } },
      { on: "done", action: "post_chat", args: { message: "still runs" } },
    ] });
    store.setStatus(human, t.id, "done");
    await tick();
    expect(hookEvents(t.id)).toEqual([
      "on done: call https://example.test/x · failed: HTTP 500",
      "on done: run `false` · failed: exit 1\nboom",
      "on done: message agent of #zzz · failed: task gone",
      "on done: post to chat · posted",
    ]);
    expect(store.get(t.id).status).toBe("done");
  });

  it("treats a failed session or workflow run as the failed trigger, once each", async () => {
    const { store, deps, tick } = setup();
    const t = store.create(human, { title: "a", hooks: [{ on: "failed", action: "post_chat", args: { message: "it broke" } }] });
    const ok = store.createSession(t.id, tmpdir());
    store.setSessionStatus(ok.id, "exited", 0, "completed");
    await tick();
    expect(deps.postChat).not.toHaveBeenCalled();
    const bad = store.createSession(t.id, tmpdir());
    store.setSessionStatus(bad.id, "exited", 1, "failed");
    await tick();
    await tick();
    expect(deps.postChat).toHaveBeenCalledTimes(1);
    const { project } = setup();
    const wf = store.createWorkflow(human, store.addProject("other", project.path + "/..").id, { name: "f", document: { entry: "x", nodes: [{ id: "x", type: "implement" }], edges: [] } });
    const run = store.createRun("agent:wf", t.id, wf);
    store.updateRun(run.id, { status: "failed", message: "x failed" });
    await tick();
    expect(deps.postChat).toHaveBeenCalledTimes(2);
    store.setStatus(human, t.id, "done");
    await tick();
    expect(deps.postChat).toHaveBeenCalledTimes(2);
  });

  it("runs shell hooks in the project's main checkout through the scoped runner", async () => {
    const { store } = setup();
    const dir = mkdtempSync(join(tmpdir(), "tt-hook-"));
    const project = store.addProject("repo", dir);
    const t = store.create(human, { title: "a", project: project.id });
    const shell = defaultShell(store, join(dir, "wt"));
    const r = await shell(t, { command: "pwd" });
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe(r.cwd);
    await expect(shell(t, { command: "ls", cwd: "/" })).rejects.toThrow(/outside the project/);
    await expect(shell({ ...t, project_id: null }, { command: "ls" })).rejects.toThrow(/no project checkout/);
  });
});

describe("hooks through the scheduler and workflows", () => {
  it("SessionManager.schedule fires hooks after the completion signal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tt-hook-mgr-"));
    const store = new Store(":memory:");
    const mgr = new SessionManager(store, { worktreeDir: join(dir, "wt"), fallbackCwd: dir, dbPath: ":memory:", maxSessions: 1, maxPerGoal: 1, claudeBin: "/nonexistent", extraArgs: [], codexBin: "/nonexistent", codexArgs: [] }, () => {});
    const next = store.create(human, { title: "next", assignee: "human:bob" });
    const t = store.create(human, { title: "first", hooks: [{ on: "done", action: "move_task", target: next.id }] });
    mgr.schedule();
    expect(store.get(next.id).status).toBe("backlog");
    store.setStatus(human, t.id, "done");
    mgr.schedule();
    mgr.schedule();
    await new Promise((r) => setTimeout(r, 20));
    expect(store.get(next.id).status).toBe("todo");
    expect(store.events(next.id).at(-1)!.body).toBe(`todo: hook: #${t.id} done`);
    expect(store.events(t.id).filter((e) => e.kind === "hook")).toHaveLength(1);
  });

  it("workflow nodes carry hooks that fire when their step settles, keyed per step", () => {
    const doc: WorkflowDocument = { entry: "a", nodes: [{ id: "a", type: "run_command", settings: { command: "true", hooks: [{ on: "done", action: "post_chat", args: { message: "step done" } }, { on: "failed", action: "post_chat", args: { message: "step failed" } }] } }], edges: [] };
    expect(workflowErrors(doc)).toEqual([]);
    expect(workflowErrors({ ...doc, nodes: [{ id: "a", type: "run_command", settings: { command: "true", hooks: [{ on: "done", action: "move_task" }] } }] })).toEqual(["node a: hooks[0]: move_task needs a target task id"]);
    const store = new Store(":memory:");
    const project = store.addProject("app", tmpdir());
    const wf = store.createWorkflow(human, project.id, { name: "f", document: doc });
    store.setDefaultWorkflow(project.id, wf.id);
    const task = store.create(human, { title: "t", project: project.id });
    const fired: unknown[] = [];
    const deps: RunnerDeps = {
      launchStep: () => { throw new Error("unused"); }, stopSession: () => {}, checkout: () => tmpdir(), refreshPr: () => {}, onChange: () => {},
      runCommand: () => ({ done: Promise.resolve({ code: 1, output: "" }), abort: () => {} }),
      fireHooks: (t, hooks, trigger, key) => fired.push([t.id, hooks.length, trigger, key]),
    };
    const runner = new WorkflowRunner(store, deps);
    runner.start(task.id);
    return new Promise<void>((resolve) => setTimeout(() => {
      const step = store.steps(store.latestRun(task.id)!.id)[0]!;
      expect(fired).toEqual([[task.id, 2, "failed", `step:${step.id}`]]);
      resolve();
    }, 20));
  });
});
