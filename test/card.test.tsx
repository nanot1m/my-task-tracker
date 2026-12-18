// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Task } from "../web/src/App";

const now = new Date("2026-12-18T12:00:00Z");
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.useFakeTimers({ now, toFake: ["Date", "setInterval", "clearInterval"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => vi.useRealTimers());

const base: Task = {
  id: "t1", title: "Fix card layout", description: "", status: "backlog", project_id: "p", parent_id: null, depth: 0,
  created_by: "human:timur", assignee: null, last_update: null, position: 1, updated_at: new Date(now.getTime() - 5 * 60_000).toISOString(),
  artifacts: [], merge: null, question: null, poll: null, session: null, waiting: false, pickup: null, conflict_resolution: null,
};
const session = { id: "s1", agent: "claude" as const, model: null, started_at: new Date(now.getTime() - 90_000).toISOString(), ended_at: null, status: "running" as const, exit_code: null, exit_reason: null };
const pr = { url: "https://github.com/acme/repo/pull/42", label: null, pr: { state: "open" as const, checks: { state: "passing" as const, total: 1, pending: 0, failed: 0 }, review: "approved" as const, mergeability: "clean" as const, error: null, fetched_at: now.toISOString() } };
const states: Record<string, Partial<Task>> = {
  backlog: {},
  todo: { status: "todo", last_update: "Waiting for a free slot" },
  in_progress: { status: "in_progress", assignee: "agent:bf23c3", session, last_update: "Restoring dropped card rules" },
  blocked: { status: "blocked", assignee: "agent:bf23c3", session: { ...session, status: "exited", exit_code: 0, exit_reason: "completed" }, question: "Merge or keep in review?" },
  in_review: { status: "in_review", assignee: "agent:bf23c3", artifacts: [pr], session: { ...session, status: "exited", exit_code: 0, exit_reason: "completed" } },
  done: { status: "done", artifacts: [pr] },
  cancelled: { status: "cancelled" },
};

async function render(task: Task) {
  const { Card } = await import("../web/src/App");
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<Card task={task} parents={new Map()} selected={false} onSelect={() => {}} />));
  return { host, unmount: () => act(() => root.unmount()) };
}

for (const [name, state] of Object.entries(states)) {
  test(`card snapshot: ${name}`, async () => {
    const { host, unmount } = await render({ ...base, ...state });
    try {
      expect(host.innerHTML.replace(/title="\d[^"]*"/g, 'title="<local time>"')).toMatchSnapshot();
    } finally { unmount(); }
  });
}

test("the title row and action row keep their structure", async () => {
  const { host, unmount } = await render({ ...base, status: "backlog" });
  try {
    const head = host.querySelector(".card > .card-head")!;
    expect([...head.children].map(el => el.className)).toEqual(["title", "card-menu"]);
    const foot = host.querySelector(".card > .card-foot")!;
    expect(foot.lastElementChild!.className).toBe("time");
    const actions = foot.querySelector(".actions")!;
    expect(actions.querySelector(".launch > .primary")!.textContent).toBe("Run");
    expect(actions.querySelector(".launch > .agent-model")).not.toBeNull();
    expect(actions.querySelector(":scope > .move")!.textContent).toContain("Ready");
  } finally { unmount(); }
});

test("stylesheet resets the title button and flattens the launch group into the action row", () => {
  const css = readFileSync("web/src/styles.css", "utf8");
  expect(css).toMatch(/^button\.title \{[^}]*border: 0;[^}]*text-align: left;/m);
  expect(css).toMatch(/\.launch \{ display: contents; \}/);
  expect(css).toMatch(/\.card-foot \.time \{[^}]*margin-left: auto;/);
});

test("a conflicting PR in review offers Retry resolve now unless a resolver is running", async () => {
  const conflicting = { ...pr, conflicts: true, pr: { ...pr.pr, mergeability: "conflicts" as const } };
  const task = { ...base, ...states.in_review, artifacts: [conflicting] } as Task;
  const labels = (host: HTMLElement) => [...host.querySelectorAll(".actions button")].map(b => b.textContent);
  let r = await render(task);
  expect(labels(r.host)).toContain("Retry resolve now");
  r.unmount();
  r = await render({ ...task, conflict_resolution: "resolving" });
  expect(labels(r.host)).not.toContain("Retry resolve now");
  r.unmount();
  r = await render({ ...base, ...states.in_review } as Task);
  expect(labels(r.host)).not.toContain("Retry resolve now");
  r.unmount();
});
