// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

test("dropping a parent on Todo announces the moved subtasks and Undo puts each card back without cascading", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { App } = await import("../web/src/App");
  HTMLElement.prototype.scrollTo = vi.fn();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  let stream: EventSource;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", class {
    constructor(url: string) {
      if (url === "/api/stream") stream = this as unknown as EventSource;
    }
    close() {}
  });
  const posts: { url: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push({ url, body: JSON.parse(String(init.body)) });
      const reply = url === "/api/tasks/goal/move" ? { id: "goal", status: "todo", moved: ["a", "b"] } : {};
      return Promise.resolve(new Response(JSON.stringify(reply), { status: 200 }));
    }
    return new Promise(() => {});
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  const base = { session: null, artifacts: [], poll: null, question: null, description: "", parent_id: null, project_id: "p",
    assignee: null, waiting: false, pickup: null, updated_at: new Date().toISOString() };
  const tasks = [
    { ...base, id: "goal", title: "Goal", status: "backlog" },
    { ...base, id: "a", title: "A", status: "backlog", parent_id: "goal" },
    { ...base, id: "b", title: "B", status: "backlog", parent_id: "goal" },
  ];
  try {
    await act(async () => root.render(<App />));
    act(() => stream.onmessage!(new MessageEvent("message", { data: JSON.stringify(tasks) })));
    const dataTransfer = { getData: () => "goal", types: ["text/task-id"], dropEffect: "move" } as unknown as DataTransfer;
    await act(async () => {
      const drop = new Event("drop", { bubbles: true, cancelable: true }) as Event & { dataTransfer: DataTransfer };
      drop.dataTransfer = dataTransfer;
      host.querySelector(".column.todo")!.dispatchEvent(drop);
    });
    expect(posts).toEqual([{ url: "/api/tasks/goal/move", body: { status: "todo", before: null } }]);
    posts.length = 0;
    const toast = host.querySelector("[role=status].toast")!;
    expect(toast.textContent).toContain("Moved parent and 2 subtasks");
    await act(async () => { [...toast.querySelectorAll("button")].find((b) => b.textContent === "Undo")!.click(); });
    expect(posts).toEqual(["goal", "a", "b"].map((id) => ({ url: `/api/tasks/${id}/status`, body: { status: "backlog", cascade: false } })));
    expect(host.querySelector(".toast")).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
