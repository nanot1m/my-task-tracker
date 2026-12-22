// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Task } from "../types";

// Snapshots contain toLocaleString() output, so pin the zone instead of inheriting the machine's.
process.env.TZ = "UTC";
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
  artifacts: [], merge: null, question: null, poll: null, session: null, waiting: false, pickup: null, slot: null, depends_on: [], blocked_by: [], conflict_resolution: null, agent: null, model: null, agent_effective: null, model_effective: null,
};
const session = { id: "s1", agent: "claude" as const, model: null, started_at: new Date(now.getTime() - 90_000).toISOString(), ended_at: null, status: "running" as const, exit_code: null, exit_reason: null };
const pr = { url: "https://github.com/acme/repo/pull/42", label: null, actor: "agent:bf23c3", created_at: now.toISOString(), pr: { state: "open" as const, checks: { state: "passing" as const, total: 1, pending: 0, failed: 0 }, review: "approved" as const, mergeability: "clean" as const, error: null, fetched_at: now.toISOString() } };
const states: Record<string, Partial<Task>> = {
  backlog: {},
  todo: { status: "todo", last_update: "Waiting for a free slot" },
  in_progress: { status: "in_progress", assignee: "agent:bf23c3", session, last_update: "Restoring dropped card rules" },
  blocked: { status: "blocked", assignee: "agent:bf23c3", session: { ...session, status: "exited", exit_code: 0, exit_reason: "completed" }, question: "Merge or keep in review?" },
  in_progress_stopped: { status: "in_progress", assignee: "agent:bf23c3", session: { ...session, status: "exited", exit_code: 1, exit_reason: "crashed" } },
  in_review: { status: "in_review", assignee: "agent:bf23c3", artifacts: [pr], session: { ...session, status: "exited", exit_code: 0, exit_reason: "completed" } },
  in_review_conflicted: { status: "in_review", assignee: "agent:bf23c3", artifacts: [{ ...pr, conflicts: true, pr: { ...pr.pr, mergeability: "conflicts" as const } }] },
  in_review_no_pr: { status: "in_review", assignee: "agent:bf23c3" },
  lost: { session: { ...session, status: "exited", exit_code: null, exit_reason: "lost" } },
  queued: { status: "in_progress", assignee: "agent:bf23c3", waiting: true, slot: "waiting for a slot (3/3 running), position 2" },
  parent_waiting: { id: "parent" },
  done: { status: "done", artifacts: [pr] },
  cancelled: { status: "cancelled" },
  issue: { type: "issue", source_id: "acme/repo#12", source_url: "https://github.com/acme/repo/issues/12" },
  jira: { type: "jira", title: "APP-12 Fix card layout", source_id: "APP-12", source_url: "https://acme.atlassian.net/browse/APP-12" },
};

const children = new Map<string, Task>([
  ["c1", { ...base, id: "c1", title: "Child one", parent_id: "parent", status: "done" }],
  ["c2", { ...base, id: "c2", title: "Child two", parent_id: "parent", status: "in_progress" }],
]);

async function render(task: Task) {
  const { Card } = await import("./Card");
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<Card task={task} parents={children} selected={false} onSelect={() => {}} />));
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

test("an imported issue shows a GitHub badge linking to the source", async () => {
  const { host, unmount } = await render({ ...base, ...states.issue });
  try {
    const link = host.querySelector<HTMLAnchorElement>(".card-head > a.task-type")!;
    expect(link.href).toBe("https://github.com/acme/repo/issues/12");
    expect(link.getAttribute("aria-label")).toBe("GitHub issue #12");
  } finally { unmount(); }
});

test("an imported Jira issue shows a Jira badge linking to the source", async () => {
  const { host, unmount } = await render({ ...base, ...states.jira });
  try {
    const link = host.querySelector<HTMLAnchorElement>(".card-head > a.task-type")!;
    expect(link.href).toBe("https://acme.atlassian.net/browse/APP-12");
    expect(link.getAttribute("aria-label")).toBe("Jira issue APP-12");
  } finally { unmount(); }
});

const labels = (host: HTMLElement) => [...host.querySelectorAll(".card > .actions > button, .card > .actions > .launch > button")].map(b => b.textContent!.trim());

test("the status row holds Chat and the time; the action row holds Run, the picker and the ready toggle", async () => {
  const { host, unmount } = await render({ ...base, status: "backlog" });
  try {
    const head = host.querySelector(".card > .card-head")!;
    expect([...head.children].map(el => el.className)).toEqual(["title", "card-menu"]);
    const foot = host.querySelector(".card > .card-foot")!;
    expect(foot.firstElementChild!.className).toContain("chat-toggle");
    expect(foot.lastElementChild!.className).toBe("time");
    expect(foot.querySelector(".actions")).toBeNull();
    expect(host.querySelectorAll(".card > .actions")).toHaveLength(1);
    expect(host.querySelector(".card > .actions .launch > .agent-model")).not.toBeNull();
    expect(labels(host)).toEqual(["Run", "Ready"]);
  } finally { unmount(); }
});

test("each state shows only its own actions and never a bare Cancel or Unassign", async () => {
  const expected: Record<string, string[]> = {
    backlog: ["Run", "Ready"], todo: ["Run", "Back to backlog"], in_progress: ["Stop"], in_progress_stopped: ["Run"], blocked: ["Run"],
    in_review: ["Merge PR", "Done"], in_review_conflicted: ["Retry resolve now", "Merge PR", "Done", "Resolve conflicts"], in_review_no_pr: ["Run", "Done"],
    lost: ["Resume", "Run", "Ready"], queued: [], parent_waiting: ["Ready"], done: [], cancelled: [], issue: ["Run", "Ready"], jira: ["Run", "Ready"],
  };
  for (const [name, state] of Object.entries(states)) {
    const { host, unmount } = await render({ ...base, ...state });
    try {
      expect(labels(host), name).toEqual(expected[name]);
      expect(host.textContent, name).not.toContain("Cancel task");
      expect(host.textContent, name).not.toContain("Unassign");
    } finally { unmount(); }
  }
});

test("the overflow menu carries Take or Unassign, Cancel task and Delete", async () => {
  for (const [name, state] of Object.entries(states)) {
    const { host, unmount } = await render({ ...base, ...state });
    document.body.append(host);
    try {
      await act(async () => host.querySelector<HTMLButtonElement>(".card-menu > button")!.click());
      const items = [...document.querySelectorAll(".card-options .label")].map(el => el.textContent);
      const finished = state.status === "done" || state.status === "cancelled";
      const live = state.session?.status === "running";
      expect(items.includes("Cancel task"), name).toBe(!finished);
      expect(items.includes("Take") || items.includes("Unassign"), name).toBe(!finished && !live);
      expect(items.includes("Delete"), name).toBe(!live);
    } finally { unmount(); host.remove(); }
  }
});

test("stylesheet resets the title button and flattens the launch group into an action row without a divider", () => {
  const css = readFileSync("web/src/card.css", "utf8");
  expect(css).toMatch(/^button\.title \{[^}]*border: 0;[^}]*text-align: left;/m);
  expect(css).toMatch(/\.card \.launch \{ display: contents; \}/);
  expect(css).toMatch(/\.card \.actions \{[^}]*border-top: 0;/);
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

test("queued chip in a narrow column truncates with the long form in its tooltip", async () => {
  const { queuedLabel } = await import("./StatusChips");
  expect(queuedLabel("waiting for a slot (3/3 running), position 2").short).toBe("Queued · 3/3 running · #2");
  expect(queuedLabel("waiting for a slot (2/3 running, one reserved for chat), position 1").short).toBe("Queued · 2/3 running · #1");
  expect(queuedLabel("waiting for a resolver slot, 1 of 1 resolving, position 1").short).toBe("Queued · 1/1 resolving · #1");
  expect(queuedLabel(null)).toEqual({ short: "Queued", long: "Queued, waiting for a slot" });
  const { host, unmount } = await render({ ...base, ...states.queued });
  host.style.width = "180px";
  try {
    const chip = host.querySelector(".badges > .chip.waiting")!;
    expect(chip.getAttribute("title")).toContain("Queued, waiting for a slot (3/3 running), position 2");
    expect(chip.querySelector(".chip-text")!.textContent).toBe("Queued · 3/3 running · #2");
    expect(chip.querySelector("button.chip-action")!.getAttribute("aria-label")).toBe("Cancel queue");
    expect(host.innerHTML).toMatchSnapshot();
  } finally { unmount(); }
});

test("a queued card names its waiting reason and links an unmet dependency", async () => {
  const dep = await render({ ...base, status: "in_progress", waiting: true, slot: "waiting for c2 Child two", depends_on: ["c2"], blocked_by: ["c2"] });
  try {
    const badge = dep.host.querySelector(".session.waiting")!;
    expect(badge.textContent).toBe("Queued · waiting for Child two");
    expect(badge.querySelector("a")?.getAttribute("href")).toBe("/tasks/c2");
  } finally { dep.unmount(); }
  const cap = await render({ ...base, status: "in_progress", waiting: true, slot: "waiting for a slot (3/3 running), position 2" });
  try { expect(cap.host.querySelector(".session.waiting")!.textContent).toBe("Queued · 3/3 running · #2"); } finally { cap.unmount(); }
  const bare = await render({ ...base, status: "in_progress", waiting: true, slot: null });
  try { expect(bare.host.querySelector(".session.waiting")!.textContent).toBe("Queued"); } finally { bare.unmount(); }
});

test("a nested row's blocked chip in a narrow column truncates with the full question in its tooltip", async () => {
  const question = "The rest of this task needs an Apple developer account with the App Store Connect API enabled; should I stop here or stub the upload?";
  const blocked = { ...base, id: "c3", title: "Upload build", parent_id: "parent", status: "blocked" as const, assignee: "agent:bf23c3", question };
  const lost = { ...session, status: "exited" as const, exit_code: null, exit_reason: "lost" };
  const { Card } = await import("./Card");
  const host = document.createElement("div");
  host.style.width = "180px";
  const root = createRoot(host);
  await act(async () => root.render(<Card task={{ ...base, id: "parent", status: "in_progress", assignee: "agent:bf23c3", session: lost }} parents={children} nested={[blocked]} selected={false} onSelect={() => {}} />));
  try {
    const chip = host.querySelector(".nested-row > .chip.badge.warn")!;
    expect(chip.getAttribute("title")).toBe(question);
    expect(chip.querySelector(".chip-text")!.textContent).toBe(question);
    expect(host.querySelector(".badges > .chip.session.exited")!.getAttribute("title")).toContain("Lost while server was down");
    expect(host.innerHTML.replace(/title="\d[^"]*"/g, 'title="<local time>"')).toMatchSnapshot();
  } finally { act(() => root.unmount()); }
});

test("stylesheet lets nested-row chips and the badge row shrink instead of overflowing the card", () => {
  const css = readFileSync("web/src/card.css", "utf8");
  expect(css).toMatch(/\.card \.badges > \.chip, \.nested-row > \.chip \{ max-width: 100%; min-width: 0; \}/);
  expect(css).toMatch(/^\.nested-row \{[^}]*flex-wrap: wrap;[^}]*min-width: 0;/m);
  expect(css).toMatch(/^\.badges \{[^}]*flex-wrap: wrap;/m);
});

test("a Backlog parent offers Ready with the subtasks it carries along and moves on click", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  vi.stubGlobal("fetch", fetchMock);
  const all = new Map<string, Task>([
    ["kid", { ...base, id: "kid", title: "Backlog child", parent_id: "goal" }],
    ["held", { ...base, id: "held", title: "Held child", parent_id: "goal", assignee: "human:tim" }],
    ["ready", { ...base, id: "ready", title: "Todo child", parent_id: "goal", status: "todo" }],
    ["grand", { ...base, id: "grand", title: "Grandchild", parent_id: "kid" }],
  ]);
  const { Card } = await import("./Card");
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = (status: Task["status"]) => act(async () => root.render(<Card task={{ ...base, id: "goal", title: "Goal", status }} parents={all} selected={false} onSelect={() => {}} />));
  try {
    await show("backlog");
    const button = host.querySelector<HTMLButtonElement>(".card > .actions > button.move")!;
    expect(button.textContent!.trim()).toBe("Ready (+2 subtasks)");
    expect(button.title).toContain("Also moves #kid Backlog child, #grand Grandchild");
    await act(async () => button.click());
    expect(fetchMock).toHaveBeenCalledWith("/api/tasks/goal/status", expect.objectContaining({ body: JSON.stringify({ status: "todo" }) }));
    await show("todo");
    expect(host.querySelector(".card > .actions > button.move")!.textContent!.trim()).toBe("Back to backlog (+1)");
    await show("in_progress");
    expect(host.querySelector(".card > .actions > button.move")).toBeNull();
  } finally { await act(() => root.unmount()); vi.unstubAllGlobals(); }
});

test("a parent card offers the agent picker next to Ready and can set it for all subtasks", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  vi.stubGlobal("fetch", fetchMock);
  const all = new Map<string, Task>([["kid", { ...base, id: "kid", title: "Kid", parent_id: "goal" }]]);
  const { Card } = await import("./Card");
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Card task={{ ...base, id: "goal", title: "Goal", agent: "codex", model: "gpt-5.5", agent_effective: "codex", model_effective: "gpt-5.5" }} parents={all} selected={false} onSelect={() => {}} />));
    const actions = host.querySelector(".card > .actions")!;
    const trigger = actions.querySelector<HTMLButtonElement>(".agent-model-trigger")!;
    expect(trigger.textContent).toContain("Codex · gpt");
    expect(trigger.nextElementSibling ?? actions.querySelector("button.move")).toBeTruthy();
    await act(async () => trigger.click());
    const agent = document.querySelector<HTMLSelectElement>('select[aria-label="Goal agent"]')!;
    await act(async () => { agent.value = "claude"; agent.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(fetchMock).toHaveBeenCalledWith("/api/tasks/goal/agent-model", expect.objectContaining({ body: JSON.stringify({ agent: "claude", model: "", subtasks: false }) }));
    const forAll = [...document.querySelectorAll("button")].find((b) => b.textContent === "Set for all subtasks")!;
    await act(async () => forAll.click());
    expect(fetchMock).toHaveBeenCalledWith("/api/tasks/goal/agent-model", expect.objectContaining({ body: JSON.stringify({ agent: "codex", model: "gpt-5.5", subtasks: true }) }));
  } finally { await act(() => root.unmount()); vi.unstubAllGlobals(); }
});

test("a nested row shows the inherited agent as a caption and its icon-only picker overrides it for the child", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  vi.stubGlobal("fetch", fetchMock);
  const inherits: Task = { ...base, id: "kid", title: "Kid", parent_id: "goal", status: "todo", agent_effective: "codex", model_effective: "gpt-5.5" };
  const own: Task = { ...base, id: "own", title: "Own", parent_id: "goal", status: "todo", agent: "claude", model: "claude-haiku-5-5", agent_effective: "claude", model_effective: "claude-haiku-5-5" };
  const all = new Map<string, Task>([["kid", inherits], ["own", own]]);
  const { Card } = await import("./Card");
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Card task={{ ...base, id: "goal", title: "Goal", status: "todo", agent: "codex", model: "gpt-5.5", agent_effective: "codex", model_effective: "gpt-5.5" }} parents={all} nested={[inherits, own]} selected={false} onSelect={() => {}} />));
    const rows = host.querySelectorAll<HTMLLIElement>(".nested-child");
    expect(rows[0]!.querySelector(".nested-agent")!.textContent).toBe("Codex · gpt-5.5 · inherited");
    expect(rows[1]!.querySelector(".nested-agent")!.textContent).toBe("Claude · haiku");
    const trigger = rows[0]!.querySelector<HTMLButtonElement>(".agent-model.compact .agent-model-trigger")!;
    expect(trigger.textContent!.trim()).toBe("");
    expect(trigger.querySelector(".lucide-square-terminal")).toBeTruthy();
    expect(rows[1]!.querySelector(".agent-model-trigger .lucide-asterisk")).toBeTruthy();
    await act(async () => trigger.click());
    const agent = document.querySelector<HTMLSelectElement>('select[aria-label="Kid agent"]')!;
    await act(async () => { agent.value = "claude"; agent.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(fetchMock).toHaveBeenCalledWith("/api/tasks/kid/agent-model", expect.objectContaining({ body: JSON.stringify({ agent: "claude", model: "", subtasks: false }) }));
    expect(fetchMock).not.toHaveBeenCalledWith("/api/tasks/goal/agent-model", expect.anything());
  } finally { await act(() => root.unmount()); vi.unstubAllGlobals(); }
});
