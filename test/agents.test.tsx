// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

test("agents page leads with attention and waiting work, folds history, filters and keeps the selection", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  const streams: Record<string, EventSource> = {};
  vi.stubGlobal("EventSource", class { constructor(url: string) { streams[url] = this as unknown as EventSource; } close() {} });
  vi.stubGlobal("fetch", (url: string) => url === "/api/projects"
    ? Promise.resolve(new Response(JSON.stringify([{ id: "p", name: "P", path: "/p" }, { id: "q", name: "Q", path: "/q" }])))
    : new Promise<Response>(() => {}));
  const { Agents } = await import("../web/src/Agents");
  const now = Date.now();
  const iso = (ms: number) => new Date(now - ms).toISOString();
  const node = (id: string, task_id: string, fields: object) => ({ id, task_id, parent_id: null, agent: "claude", model: null, status: "exited", exit_code: 0, exit_reason: null, started_at: iso(7200000), ended_at: iso(3600000), project_id: "p", project: "P", task_title: task_id, task_status: "in_progress", question: null, poll: null, last_activity_at: null, last_activity: null, ...fields });
  const base = { description: "", parent_id: null, project_id: "p", assignee: null, artifacts: [], merge: null, question: null, poll: null, session: null, waiting: false, pickup: null, last_update: null, updated_at: iso(0) };
  const sessionOf = (n: ReturnType<typeof node>) => n;
  const nodes = [
    node("old", "t-old", { ended_at: iso(2 * 86400000) }),
    node("failed", "t-failed", { exit_code: 1 }),
    node("run", "t-run", { status: "running", ended_at: null, project_id: "q", project: "Q" }),
    node("ask", "t-ask", { status: "running", ended_at: null, task_id: "t-ask" }),
  ];
  const tasks = [
    { ...base, id: "t-old", title: "Old", status: "done", session: sessionOf(nodes[0]!) },
    { ...base, id: "t-failed", title: "Failed", status: "in_progress", session: sessionOf(nodes[1]!) },
    { ...base, id: "t-run", title: "Running", status: "in_progress", session: sessionOf(nodes[2]!), project_id: "q" },
    { ...base, id: "t-ask", title: "Asking", status: "blocked", question: "Which DB?", session: sessionOf(nodes[3]!) },
    { ...base, id: "t-wait", title: "Queued", status: "todo", pickup: "waiting for slot" },
  ];
  const host = document.createElement("div");
  const root = createRoot(host);
  const headings = () => [...host.querySelectorAll(".agent-group h2")].map(h => h.textContent);
  const send = (url: string, data: unknown) => act(() => streams[url]!.onmessage!(new MessageEvent("message", { data: JSON.stringify(data) })));
  try {
    await act(async () => root.render(<Agents />));
    await send("/api/agents/stream", { nodes, edges: [] });
    await send("/api/stream", tasks);
    expect(headings()).toEqual(["Needs attention · 2", "Waiting · 1", "Active sessions · 2", "Recent failures · 1", "Older history · 1", "Live graph · 4"]);
    expect(host.querySelector(".stat")?.textContent).toBe("2 running · 2 need attention · 1 waiting");
    const attention = host.querySelector('[aria-label="Needs attention"]')!;
    expect(attention.textContent).toContain("Which DB?");
    expect(attention.textContent).toContain("Failed");
    expect(host.querySelector('[aria-label="Waiting"]')?.textContent).toContain("waiting for slot");
    const history = [...host.querySelectorAll("details")];
    expect(history.every(d => !d.open)).toBe(true);
    expect(host.textContent).not.toContain("t-old");
    expect(host.querySelector("svg .node")).toBeNull();

    await act(async () => { history[1]!.open = true; history[1]!.dispatchEvent(new Event("toggle")); });
    expect(host.querySelectorAll("svg .node")).toHaveLength(4);

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Active sessions"] article:last-of-type button')!.click());
    const dialog = () => host.querySelector("dialog.agent-inspector");
    expect(dialog()?.textContent).toContain("agent:run");
    await send("/api/agents/stream", { nodes: [...nodes, node("new", "t-run", { status: "running", ended_at: null, project_id: "q", project: "Q" })], edges: [] });
    expect(dialog()?.textContent).toContain("agent:run");
    expect(host.querySelector('svg .node[aria-pressed="true"]')?.getAttribute("aria-label")).toContain("run");

    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Project"], .project-switcher select')!;
    await act(async () => { select.value = "q"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(headings()).toEqual(["Needs attention · 0", "Waiting · 0", "Active sessions · 2", "Recent failures · 0", "Older history · 0", "Live graph · 2"]);
    const status = host.querySelector<HTMLSelectElement>('select[aria-label="Filter by status"]')!;
    await act(async () => { status.value = "blocked"; status.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(headings()[2]).toBe("Active sessions · 0");
    expect(host.textContent).toContain("No agent is running.");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
