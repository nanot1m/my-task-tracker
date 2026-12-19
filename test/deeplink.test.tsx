// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

test("#/task/<id>/logs/<run> opens the task detail on the focused run log and clears the hash", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { App } = await import("../web/src/App");
  const { parseTaskLink, taskLink } = await import("../web/src/routes");
  expect(parseTaskLink("#/task/abc")).toEqual({ id: "abc", tab: "Activity", run: undefined });
  expect(parseTaskLink(taskLink("abc", "s1").slice(1))).toEqual({ id: "abc", tab: "Logs", run: "s1" });
  expect(parseTaskLink("#/git/p")).toBeNull();
  HTMLElement.prototype.scrollTo = vi.fn();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let stream: EventSource;
  vi.stubGlobal("EventSource", class {
    constructor(url: string) { if (url === "/api/stream") stream = this as unknown as EventSource; }
    close() {}
  });
  const fetched: string[] = [];
  vi.stubGlobal("fetch", (url: string) => {
    fetched.push(url);
    if (url === "/api/projects") return Promise.resolve(new Response(JSON.stringify([{ id: "p", name: "P", path: "/p" }, { id: "q", name: "Q", path: "/q" }])));
    if (url.endsWith("/activity")) return Promise.resolve(new Response(JSON.stringify({ items: [], runs: [{ id: "s1", agent: "claude", status: "exited", started_at: new Date().toISOString() }, { id: "s2", agent: "claude", status: "running", started_at: new Date().toISOString() }] })));
    if (url.startsWith("/api/sessions/")) return Promise.resolve(new Response(JSON.stringify({ lines: [{ kind: "stderr", text: "boom" }], next: 1 })));
    return new Promise<Response>(() => {});
  });
  localStorage.setItem("tt.project", "p");
  localStorage.setItem("tt.layout", JSON.stringify({ open: false, sidebarOpen: false }));
  location.hash = taskLink("abc", "s1").slice(1);
  const host = document.createElement("div");
  const root = createRoot(host);
  const session = { id: "s2", agent: "claude", status: "running", exit_code: null, exit_reason: null, started_at: new Date().toISOString(), ended_at: null, model: null };
  const task = { id: "abc", title: "Deep", status: "in_progress", session, artifacts: [], hooks: [], poll: null, question: null, description: "", parent_id: null, project_id: "q", assignee: "agent:s2", waiting: false, pickup: null, updated_at: new Date().toISOString() };
  try {
    await act(async () => root.render(<App />));
    await act(async () => stream.onmessage!(new MessageEvent("message", { data: JSON.stringify([task]) })));
    await act(async () => { await Promise.resolve(); });
    expect(location.hash).toBe("");
    expect(location.pathname).toBe("/tasks/abc");
    expect(localStorage.getItem("tt.project")).toBe("");
    const detail = host.querySelector(".detail")!;
    expect(detail.textContent).toContain("Deep");
    expect(detail.querySelector('.task-tabs [aria-pressed="true"]')?.textContent).toBe("Logs");
    const runs = [...detail.querySelectorAll("details")];
    expect(runs.map(d => d.open)).toEqual([true, false]);
    expect(runs[0]!.textContent).toContain("boom");
    expect(fetched.filter(u => u.startsWith("/api/sessions/s1/log"))).toHaveLength(1);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    localStorage.clear();
    history.replaceState(null, "", "/");
  }
});
