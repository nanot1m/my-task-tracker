import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Store, StoreError, type Session, type WorkflowRun } from "../src/store.js";
import { SessionManager } from "../src/sessions/index.js";
import { WORKFLOW_TEMPLATES, type WorkflowDocument } from "../src/workflow.js";
import { runCommand } from "../src/workflow/command.js";
import { MAX_STEPS, WorkflowRunner, type RunnerDeps, type StepLaunch } from "../src/workflow/runner.js";

const human = "human:alice";
const template = (name: string): WorkflowDocument => structuredClone(WORKFLOW_TEMPLATES.find((t) => t.name === name)!.document);

const setup = (document: WorkflowDocument, name = "flow") => {
  const store = new Store(":memory:");
  const project = store.addProject("app", tmpdir());
  const workflow = store.createWorkflow(human, project.id, { name, document });
  store.setDefaultWorkflow(project.id, workflow.id);
  const task = store.create(human, { title: "ship it", project: project.id });
  const launched: { task: string; step: StepLaunch; session: Session }[] = [];
  const stopped: string[] = [];
  const deps: RunnerDeps = {
    launchStep: (t, step) => {
      const session = store.createSession(t.id, tmpdir(), { actor: step.actor, agent: step.agent, model: step.model ?? null });
      launched.push({ task: t.id, step, session });
      return session;
    },
    stopSession: (id) => { stopped.push(id); store.setSessionStatus(id, "exited", null, "stopped"); },
    checkout: () => tmpdir(),
    runCommand,
    refreshPr: vi.fn(),
    onChange: () => {},
  };
  const runner = new WorkflowRunner(store, deps);
  // The fake agent: report an outcome (or not) and exit with a code.
  const finish = (outcome: string | null, code = 0) => {
    const { session } = launched.at(-1)!;
    if (outcome) store.reportStepOutcome(session.actor, task.id, outcome, `${outcome} summary`);
    store.setSessionStatus(session.id, "exited", code, code === 0 ? "completed" : "failed");
    runner.tick();
  };
  const run = () => store.latestRun(task.id)!;
  const steps = () => store.steps(run().id).map((s) => `${s.node}:${s.status}${s.outcome ? `=${s.outcome}` : ""}`);
  const stepEvents = () => store.events(task.id).filter((e) => e.kind === "step").map((e) => e.body.split("\n")[0]);
  return { store, project, workflow, task, runner, deps, launched, stopped, finish, run, steps, stepEvents };
};

describe("WorkflowRunner", () => {
  it("leaves tasks without a workflow alone", () => {
    const { store, runner, project } = setup(template("simple"));
    store.setDefaultWorkflow(project.id, null);
    const plain = store.create(human, { title: "plain", project: project.id });
    expect(runner.start(plain.id)).toBeNull();
    expect(store.latestRun(plain.id)).toBeNull();
  });

  it("runs a linear workflow step by step with the node's agent, model and skills", () => {
    const doc: WorkflowDocument = {
      entry: "plan",
      nodes: [
        { id: "plan", type: "plan", settings: { agent: "codex", model: "gpt-5.5", skills: ["tdd"] } },
        { id: "implement", type: "implement", label: "Build it", settings: { instructions: "Keep it small." } },
        { id: "open_pr", type: "open_pr" },
      ],
      edges: [{ id: "a", from: "plan", to: "implement" }, { id: "b", from: "implement", to: "open_pr" }],
    };
    const { store, task, runner, launched, finish, run, steps, stepEvents } = setup(doc, "linear");
    const started = runner.start(task.id, { agent: "claude", model: "claude-opus-5-5" })!;
    expect(started).toMatchObject({ status: "running", current: "plan", workflow_name: "linear", version: 1 });
    expect(store.get(task.id)).toMatchObject({ status: "in_progress", assignee: started.actor });
    expect(launched).toHaveLength(1);
    expect(launched[0]!.step).toMatchObject({ actor: started.actor, agent: "codex", model: "gpt-5.5", skills: ["tdd"] });
    expect(launched[0]!.step.prompt).toContain('You are executing step "plan" (plan, attempt 1)');
    expect(launched[0]!.step.prompt).toContain("This is the first step.");
    expect(launched[0]!.step.prompt).toContain(`call report_outcome for task ${task.id}`);
    expect(steps()).toEqual(["plan:running"]);

    runner.tick();
    expect(launched).toHaveLength(1);
    finish("done");
    expect(steps()).toEqual(["plan:done=done", "implement:running"]);
    expect(launched[1]!.step).toMatchObject({ actor: started.actor, agent: "claude", model: "claude-opus-5-5" });
    expect(launched[1]!.step.prompt).toContain('step "Build it" (implement, attempt 1)');
    expect(launched[1]!.step.prompt).toContain("- plan (plan, attempt 1): done · done · done summary");
    expect(launched[1]!.step.prompt).toContain("Keep it small.");
    expect(launched[1]!.step.prompt).toContain("Do not open a pull request; a later step does that.");
    finish("done");
    expect(launched[2]!.step.prompt).toContain("open a pull request with gh");
    finish("done");
    expect(run()).toMatchObject({ status: "done", message: "finished after open_pr" });
    expect(steps()).toEqual(["plan:done=done", "implement:done=done", "open_pr:done=done"]);
    const done = store.steps(run().id);
    for (const s of done) expect(s.ended_at).not.toBeNull();
    expect(stepEvents()).toEqual([
      "workflow linear v1 started", `plan started in session ${launched[0]!.session.id}`, "plan: reported done · done summary", expect.stringMatching(/^plan done in \d+s$/),
      `Build it started in session ${launched[1]!.session.id}`, "Build it: reported done · done summary", expect.stringMatching(/^Build it done in \d+s$/),
      `open_pr started in session ${launched[2]!.session.id}`, "open_pr: reported done · done summary", expect.stringMatching(/^open_pr done in \d+s$/),
      "workflow linear done: finished after open_pr",
    ]);
    expect(() => runner.start(task.id)).not.toThrow();
  });

  it("branches on the test outcome and loops back to implement", () => {
    const { task, runner, launched, finish, run, steps } = setup(template("simple"));
    runner.start(task.id);
    finish("done");
    expect(steps()).toEqual(["implement:done=done", "test:running"]);
    finish("failed");
    expect(run().outputs.tests_passed).toBe(false);
    expect(steps()).toEqual(["implement:done=done", "test:done=failed", "implement:running"]);
    expect(launched.at(-1)!.step.prompt).toContain("(implement, attempt 2)");
    expect(launched.at(-1)!.step.prompt).toContain("- test (test, attempt 1): done · failed · failed summary");
    finish("done");
    finish("passed");
    expect(run().outputs.tests_passed).toBe(true);
    expect(steps()).toEqual(["implement:done=done", "test:done=failed", "implement:done=done", "test:done=passed", "open_pr:running"]);
    finish("done");
    expect(run().status).toBe("done");
  });

  it("counts loop iterations and stops at the guard", () => {
    const doc = template("tdd-loop");
    doc.edges.find((e) => e.id === "loop-write_test")!.condition = { kind: "iterations_below", max: 2 };
    const { task, runner, finish, run, steps } = setup(doc);
    runner.start(task.id);
    const round = () => { finish("done"); finish("done"); finish("passed"); };
    round();
    expect(run().iterations).toEqual({ loop: 1 });
    expect(steps().at(-2)).toBe("loop:done=iteration 1");
    expect(steps().at(-1)).toBe("write_test:running");
    round();
    expect(run().iterations).toEqual({ loop: 2 });
    expect(steps().at(-1)).toBe("open_pr:running");
    finish("done");
    expect(run().status).toBe("done");
    expect(steps().filter((s) => s.startsWith("write_test"))).toHaveLength(2);
  });

  it("fails a run that never reaches an end", () => {
    const doc: WorkflowDocument = { entry: "a", nodes: [{ id: "a", type: "condition" }, { id: "b", type: "condition" }], edges: [{ id: "ab", from: "a", to: "b" }, { id: "ba", from: "b", to: "a" }] };
    const { task, runner, run } = setup(doc);
    runner.start(task.id);
    expect(run()).toMatchObject({ status: "failed", message: expect.stringContaining(`stopped after ${MAX_STEPS} steps`) });
  });

  it("asks humans through polls and questions and branches on the answer", () => {
    const { store, task, runner, launched, finish, run, steps } = setup(template("plan-first"));
    runner.start(task.id);
    finish("done");
    expect(steps()).toEqual(["plan:done=done", "ask_human:waiting"]);
    const poll = store.openPoll(task.id)!;
    expect(poll).toMatchObject({ question: "Approve the plan?", options: ["approve", "revise"], actor: run().actor });
    expect(store.get(task.id).status).toBe("blocked");
    expect(run().status).toBe("waiting");
    runner.tick();
    expect(launched).toHaveLength(1);
    store.vote(human, poll.id, [1]);
    store.closePoll(human, poll.id);
    runner.tick();
    expect(run().outputs.answer).toBe("revise");
    expect(steps()).toEqual(["plan:done=done", "ask_human:done=revise", "plan:running"]);
    expect(store.get(task.id).status).toBe("in_progress");
    finish("done");
    const second = store.openPoll(task.id)!;
    store.vote(human, second.id, [0]);
    store.closePoll(human, second.id);
    runner.tick();
    expect(steps().at(-1)).toBe("implement:running");

    const free: WorkflowDocument = {
      entry: "ask", nodes: [{ id: "ask", type: "ask_human", settings: { question: "Which colour?" } }, { id: "red", type: "implement" }, { id: "other", type: "review" }],
      edges: [{ id: "r", from: "ask", to: "red", condition: { kind: "human_answer", matches: "^red" } }, { id: "o", from: "ask", to: "other" }],
    };
    const q = setup(free, "question");
    q.runner.start(q.task.id);
    expect(q.store.get(q.task.id)).toMatchObject({ status: "blocked", last_update: "Which colour?" });
    expect(q.launched).toHaveLength(0);
    q.store.answer(human, q.task.id, "Red, please");
    q.runner.tick();
    expect(q.steps()).toEqual(["ask:done=Red, please", "red:running"]);
  });

  it("runs commands in the worktree and branches on the exit code", async () => {
    const doc: WorkflowDocument = {
      entry: "check",
      nodes: [{ id: "check", type: "test", settings: { command: "echo nope >&2; exit 3" } }, { id: "fix", type: "run_command", settings: { command: "echo fixed" } }, { id: "ship", type: "open_pr" }],
      edges: [{ id: "ok", from: "check", to: "ship", condition: { kind: "tests_passed" } }, { id: "ko", from: "check", to: "fix", condition: { kind: "tests_failed" } }, { id: "f", from: "fix", to: "ship" }],
    };
    const { task, runner, launched, run, steps, store } = setup(doc, "commands");
    runner.start(task.id);
    expect(steps()).toEqual(["check:running"]);
    await vi.waitFor(() => expect(steps()).toEqual(["check:failed=failed", "fix:done=passed", "ship:running"]));
    const [check, fix] = store.steps(run().id);
    expect(check!.result).toMatchObject({ ok: false, exit_code: 3, detail: "exit 3\nnope" });
    expect(fix!.result).toMatchObject({ ok: true, exit_code: 0, detail: "exit 0\nfixed" });
    expect(run().outputs.tests_passed).toBe(false);
    expect(launched).toHaveLength(1);
    expect(launched[0]!.step.prompt).toContain("- check (test, attempt 1): failed · failed · exit 3");
  });

  it("retries failed agent steps per node settings, then fails the run; Retry and Skip continue it", () => {
    const doc: WorkflowDocument = {
      entry: "implement",
      nodes: [{ id: "implement", type: "implement", settings: { retries: 1 } }, { id: "test", type: "test" }, { id: "open_pr", type: "open_pr" }],
      edges: [{ id: "a", from: "implement", to: "test" }, { id: "b", from: "test", to: "open_pr", condition: { kind: "tests_passed" } }, { id: "c", from: "test", to: "implement", condition: { kind: "tests_failed" } }],
    };
    const { store, task, runner, launched, stopped, finish, run, steps, stepEvents } = setup(doc, "retries");
    runner.start(task.id);
    finish(null, 1);
    expect(steps()).toEqual(["implement:failed", "implement:running"]);
    expect(stepEvents()).toContain("implement retrying (1/1)");
    finish(null, 2);
    expect(run()).toMatchObject({ status: "failed", current: "implement", message: expect.stringMatching(/^implement failed: session \w+ failed \(exit 2\)/) });
    expect(steps()).toEqual(["implement:failed", "implement:failed"]);
    expect(() => runner.control(human, task.id, "skip")).toThrow(/no open workflow step/);

    runner.control(human, task.id, "retry");
    expect(run().status).toBe("running");
    expect(steps()).toEqual(["implement:failed", "implement:failed", "implement:running"]);
    expect(launched.at(-1)!.step.prompt).toContain("(implement, attempt 3)");
    finish("done");
    expect(steps().at(-1)).toBe("test:running");

    const live = launched.at(-1)!.session.id;
    runner.control(human, task.id, "skip");
    expect(stopped).toEqual([live]);
    expect(store.steps(run().id).at(-2)).toMatchObject({ node: "test", status: "skipped", outcome: "skipped", detail: `skipped by ${human}` });
    expect(run().outputs.tests_passed).toBe(true);
    expect(steps().at(-1)).toBe("open_pr:running");
    expect(stepEvents()).toContain("test skipped");

    runner.control(human, task.id, "retry");
    expect(stopped).toHaveLength(2);
    expect(steps().slice(-2)).toEqual(["open_pr:failed", "open_pr:running"]);
    expect(store.steps(run().id).at(-2)!.detail).toBe(`retried by ${human}`);
    finish("done");
    expect(run().status).toBe("done");
    expect(() => runner.control(human, task.id, "retry")).toThrow(/no workflow step to retry/);
  });

  it("waits for GitHub mergeability after opening a PR and branches on it", () => {
    const doc: WorkflowDocument = {
      entry: "open_pr",
      nodes: [{ id: "open_pr", type: "open_pr" }, { id: "resolve_conflicts", type: "resolve_conflicts" }, { id: "review", type: "review" }],
      edges: [
        { id: "ok", from: "open_pr", to: "review", condition: { kind: "pr_mergeable" } },
        { id: "ko", from: "open_pr", to: "resolve_conflicts", condition: { kind: "pr_not_mergeable" } },
        { id: "again", from: "resolve_conflicts", to: "open_pr" },
      ],
    };
    const { store, task, runner, deps, launched, finish, run, steps } = setup(doc, "pr");
    runner.start(task.id);
    const url = "https://github.com/o/r/pull/7";
    store.addArtifact(run().actor, task.id, url);
    finish("done");
    expect(steps()).toEqual(["open_pr:waiting=done"]);
    expect(run().status).toBe("waiting");
    expect(deps.refreshPr).toHaveBeenCalledWith(task.id);
    runner.tick();
    expect(steps()).toEqual(["open_pr:waiting=done"]);
    const status = { state: "open" as const, checks: { state: "none" as const, total: 0, pending: 0, failed: 0 }, review: "none" as const, error: null };
    store.putPrStatus(url, { ...status, mergeability: "conflicts" });
    runner.tick();
    expect(run().outputs.pr_mergeable).toBe(false);
    expect(steps()).toEqual(["open_pr:done=done", "resolve_conflicts:running"]);
    expect(launched.at(-1)!.step.prompt).toContain(`Resolve conflicts for existing PR ${url}`);
    store.putPrStatus(url, { ...status, mergeability: "clean" });
    finish("done");
    expect(steps().slice(-2)).toEqual(["resolve_conflicts:done=done", "open_pr:running"]);
    finish("done");
    expect(steps().at(-1)).toBe("review:running");
    expect(run().outputs.pr_mergeable).toBe(true);
  });

  it("continues a run from the store after a restart and adopts a resumed session", () => {
    const { store, task, deps, launched, run, steps } = setup(template("simple"), "restart");
    new WorkflowRunner(store, deps).start(task.id);
    const first = launched[0]!.session;
    store.reportStepOutcome(first.actor, task.id, "done");
    store.setSessionStatus(first.id, "exited", 0, "completed");

    const again = new WorkflowRunner(store, deps);
    again.tick();
    expect(steps()).toEqual(["implement:done=done", "test:running"]);
    const lost = launched[1]!.session;
    store.setSessionStatus(lost.id, "exited", null, "lost");
    const resumed = store.createSession(task.id, tmpdir(), { actor: lost.actor });
    again.tick();
    expect(store.steps(run().id).at(-1)!.session_id).toBe(resumed.id);
    expect(steps()).toEqual(["implement:done=done", "test:running"]);
    store.reportStepOutcome(resumed.actor, task.id, "passed");
    store.setSessionStatus(resumed.id, "exited", 0, "completed");
    again.tick();
    expect(steps().at(-1)).toBe("open_pr:running");
  });

  it("cancels the run and stops its step when the task is closed", () => {
    const { store, task, runner, stopped, launched, run } = setup(template("simple"), "cancel");
    runner.start(task.id);
    store.setStatus(human, task.id, "cancelled");
    runner.tick();
    expect(stopped).toEqual([launched[0]!.session.id]);
    expect(run()).toMatchObject({ status: "cancelled", message: "task cancelled" });
    expect(store.steps(run().id)[0]).toMatchObject({ status: "failed", detail: "task cancelled" });
  });

  it("keeps waiting while no slot is free and refuses a second concurrent run", () => {
    const { store, task, runner, deps, run, steps } = setup(template("simple"), "slots");
    let full = true;
    const real = deps.launchStep;
    deps.launchStep = (t, s) => { if (full) throw new StoreError("max 1 concurrent sessions"); return real(t, s); };
    runner.start(task.id);
    expect(steps()).toEqual(["implement:waiting"]);
    expect(store.steps(run().id)[0]!.detail).toBe("waiting to start: max 1 concurrent sessions");
    runner.tick();
    expect(steps()).toEqual(["implement:waiting"]);
    expect(() => runner.start(task.id)).toThrow(/already running workflow slots/);
    full = false;
    runner.tick();
    expect(steps()).toEqual(["implement:running"]);
    expect(store.steps(run().id)[0]!.detail).toBeNull();
    expect(run().status).toBe("running");
  });

  it("only lets the step's own actor report an outcome", () => {
    const { store, task, runner, run } = setup(template("simple"));
    expect(() => store.reportStepOutcome("agent:x", task.id, "done")).toThrow(/no workflow step in progress/);
    runner.start(task.id);
    expect(() => store.reportStepOutcome("agent:x", task.id, "done")).toThrow(/belongs to/);
    expect(() => store.reportStepOutcome(run().actor, task.id, "  ")).toThrow(/outcome is required/);
    expect(store.reportStepOutcome(run().actor, task.id, " Passed ", "all green")).toMatchObject({ outcome: "passed", detail: "all green" });
  });
});

describe("SessionManager with workflows", () => {
  const fakeClaude = (dir: string) => {
    const bin = join(dir, "claude");
    writeFileSync(bin, "#!/bin/sh\necho '{\"type\":\"result\",\"subtype\":\"success\"}'\n");
    chmodSync(bin, 0o755);
    return bin;
  };

  it("launching a task with a workflow starts a run whose first step is a session; others launch plainly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tt-wf-"));
    const store = new Store(join(dir, "t.db"));
    const bin = fakeClaude(dir);
    const mgr = new SessionManager(store, { worktreeDir: join(dir, "wt"), fallbackCwd: dir, dbPath: join(dir, "t.db"), maxSessions: 3, maxPerGoal: 2, claudeBin: bin, extraArgs: [], codexBin: bin, codexArgs: [] }, () => {});
    const project = store.addProject("p", dir);
    const w = store.createWorkflow(human, project.id, { template: "simple" });
    const flow = store.create(human, { title: "with workflow", project: project.id });
    store.setTaskWorkflow(human, flow.id, w.id);
    const plain = store.create(human, { title: "plain", project: project.id });

    const s = mgr.launch(flow.id) as Session;
    const run = store.activeRun(flow.id) as WorkflowRun;
    expect(run).toMatchObject({ status: "running", current: "implement" });
    expect(s.actor).toBe(run.actor);
    expect(store.get(flow.id).assignee).toBe(run.actor);
    expect(store.steps(run.id)[0]).toMatchObject({ node: "implement", session_id: s.id, status: "running" });
    expect(store.board().find((t) => t.id === flow.id)!.workflow_run).toMatchObject({ id: run.id, steps: [{ node: "implement" }] });

    const p = mgr.launch(plain.id) as Session;
    expect(p.actor).toBe(`agent:${p.id}`);
    expect(store.latestRun(plain.id)).toBeNull();
    await vi.waitFor(() => expect(store.getSession(s.id).status).toBe("exited"), { timeout: 5000 });
    await vi.waitFor(() => {
      mgr.schedule();
      const steps = store.steps(run.id);
      expect(steps[0]).toMatchObject({ node: "implement", status: "done" });
      expect(steps[1]).toMatchObject({ node: "test" });
    });
    expect(store.events(flow.id).some((e) => e.body.startsWith("agent session exited with code"))).toBe(false);
    mgr.stopAll();
    await vi.waitFor(() => expect(store.activeSessions()).toHaveLength(0), { timeout: 5000 });
  }, 15_000);
});
