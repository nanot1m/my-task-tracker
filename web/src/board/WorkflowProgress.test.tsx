// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkflowRun } from "../types";
import { nodeRows, stepDuration, WorkflowProgress } from "./WorkflowProgress";

const now = new Date("2026-12-18T12:00:00Z");
beforeEach(() => {
  vi.useFakeTimers({ now, toFake: ["Date"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
});
afterEach(() => vi.useRealTimers());

const at = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();
const run: WorkflowRun = {
  id: "r1", workflow_name: "simple", version: 2, status: "running", current: "implement", message: null, iterations: {}, started_at: at(600), ended_at: null,
  document: { entry: "implement", nodes: [{ id: "implement", type: "implement" }, { id: "test", type: "test", label: "Run tests" }, { id: "open_pr", type: "open_pr" }], edges: [] },
  steps: [
    { id: 1, node: "implement", type: "implement", label: "implement", attempt: 1, session_id: "s1", status: "done", outcome: "done", detail: null, started_at: at(600), ended_at: at(400) },
    { id: 2, node: "test", type: "test", label: "Run tests", attempt: 1, session_id: "s2", status: "done", outcome: "failed", detail: "2 tests failing", started_at: at(400), ended_at: at(300) },
    { id: 3, node: "implement", type: "implement", label: "implement", attempt: 2, session_id: "s3", status: "running", outcome: null, detail: null, started_at: at(90), ended_at: null },
  ],
};

test("nodeRows shows the latest visit per node with the current one marked", () => {
  const rows = nodeRows(run);
  expect(rows.map((r) => [r.id, r.last?.status ?? null, r.visits, r.current])).toEqual([["implement", "running", 2, true], ["test", "done", 1, false], ["open_pr", null, 0, false]]);
  expect(stepDuration(run.steps[0]!)).toBe("3m 20s");
  expect(stepDuration(run.steps[2]!)).toBe("1m 30s");
  expect(stepDuration({ started_at: at(7200), ended_at: at(0) })).toBe("2h 0m");
});

async function render(ui: React.ReactElement) {
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(ui));
  return { host, unmount: () => act(() => root.unmount()) };
}

test("compact card view lists every node and highlights the current one", async () => {
  const { host, unmount } = await render(<WorkflowProgress taskId="t1" run={run} compact />);
  try {
    const steps = [...host.querySelectorAll(".wf-step")];
    expect(steps.map((s) => s.textContent)).toEqual(["implement", "Run tests", "open_pr"]);
    expect(steps[0]!.className).toContain("current");
    expect(steps[1]!.getAttribute("title")).toBe("Run tests · done (failed) · 1m 40s");
    expect(host.querySelector(".wf-progress")!.getAttribute("title")).toBe("Workflow simple v2 · running");
    expect(host.querySelector("button")).toBeNull();
  } finally { unmount(); }
});

test("detail view shows results, durations and skip/retry controls that call the API", async () => {
  const { host, unmount } = await render(<WorkflowProgress taskId="t1" run={run} />);
  try {
    const items = [...host.querySelectorAll(".wf-steps li")];
    expect(items.map((li) => li.getAttribute("aria-current"))).toEqual(["step", null, null]);
    expect(items[0]!.querySelector(".wf-type")!.textContent).toBe("implement · ×2");
    expect(items[1]!.querySelector(".wf-result")!.textContent).toBe("done · failed · 1m 40s");
    expect(items[1]!.querySelector(".wf-detail")!.textContent).toBe("2 tests failing");
    expect(items[2]!.querySelector(".wf-result")).toBeNull();
    const buttons = [...host.querySelectorAll("button")].map((b) => b.textContent);
    expect(buttons).toEqual([" Skip step", " Retry step"]);
    await act(async () => host.querySelectorAll("button")[0]!.click());
    expect(fetch).toHaveBeenCalledWith("/api/tasks/t1/workflow-step", expect.objectContaining({ method: "POST", body: JSON.stringify({ action: "skip" }) }));
  } finally { unmount(); }
});

test("a finished run shows its message and only a failed run keeps Retry", async () => {
  const done = await render(<WorkflowProgress taskId="t1" run={{ ...run, status: "done", current: null, message: "finished after open_pr" }} />);
  try {
    expect(done.host.querySelector(".wf-message")!.textContent).toBe("finished after open_pr");
    expect(done.host.querySelector("button")).toBeNull();
  } finally { done.unmount(); }
  const failed = await render(<WorkflowProgress taskId="t1" run={{ ...run, status: "failed", message: "implement failed" }} />);
  try {
    expect([...failed.host.querySelectorAll("button")].map((b) => b.textContent)).toEqual([" Retry step"]);
    expect(failed.host.querySelector(".wf-steps li")!.className).toContain("current");
  } finally { failed.unmount(); }
});
