// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

test("same-column subtasks nest under the parent card, drag alone, and collapse past five", async () => {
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
      return Promise.resolve(new Response("{}", { status: 200 }));
    }
    return new Promise(() => {});
  });
  localStorage.clear();
  const host = document.createElement("div");
  const root = createRoot(host);
  const base = { session: null, artifacts: [], poll: null, question: null, description: "", parent_id: null, project_id: "p",
    assignee: null, waiting: false, pickup: null, updated_at: new Date().toISOString() };
  const tasks = [
    { ...base, id: "goal", title: "Goal", status: "todo" },
    { ...base, id: "a", title: "Alpha", status: "todo", parent_id: "goal" },
    { ...base, id: "b", title: "Beta", status: "todo", parent_id: "goal", assignee: "agent:x" },
    { ...base, id: "g", title: "Grandchild", status: "todo", parent_id: "a" },
    { ...base, id: "d", title: "Delta", status: "done", parent_id: "goal" },
  ];
  const send = (list: object[]) => act(() => stream.onmessage!(new MessageEvent("message", { data: JSON.stringify(list) })));
  try {
    await act(async () => root.render(<App />));
    send(tasks);
    const todo = host.querySelector(".column.todo")!;
    expect(todo.querySelectorAll(".card").length).toBe(1);
    expect(todo.querySelector(".count")?.textContent).toBe("4");
    expect([...todo.querySelectorAll(".nested-child .title")].map(el => el.textContent)).toEqual(["Alpha", "Beta", "Grandchild"]);
    expect(todo.querySelector(".card .child-progress")?.textContent).toContain("1/3 completed");
    expect(todo.querySelectorAll(".nested-child button").length).toBeGreaterThan(3);
    const done = host.querySelector(".column.done")!;
    expect(done.querySelectorAll(".card").length).toBe(1);
    expect(done.querySelector(".card .parent")?.textContent).toBe("Goal");

    const dataTransfer = { setData: vi.fn(), getData: () => "a", types: ["text/task-id"], effectAllowed: "", dropEffect: "move" } as unknown as DataTransfer;
    const child = todo.querySelector(".nested-child")!;
    const start = new Event("dragstart", { bubbles: true, cancelable: true }) as Event & { dataTransfer: DataTransfer };
    start.dataTransfer = dataTransfer;
    act(() => { child.dispatchEvent(start); });
    expect(dataTransfer.setData).toHaveBeenCalledTimes(1);
    expect(dataTransfer.setData).toHaveBeenCalledWith("text/task-id", "a");
    await act(async () => {
      const drop = new Event("drop", { bubbles: true, cancelable: true }) as Event & { dataTransfer: DataTransfer };
      drop.dataTransfer = dataTransfer;
      host.querySelector(".column.backlog")!.dispatchEvent(drop);
    });
    expect(posts).toEqual([{ url: "/api/tasks/a/move", body: { status: "backlog", before: null } }]);

    act(() => todo.querySelector<HTMLButtonElement>(".nested-toggle")!.click());
    expect(todo.querySelector(".nested-list")).toBeNull();
    expect(localStorage.getItem("tt.nest.goal")).toBe("1");

    const query = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(query, "beta");
      query.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect([...host.querySelectorAll(".column.todo .card .title")].map(el => el.textContent)).toEqual(["Beta"]);
    expect(host.querySelector(".column.todo .card .parent")?.textContent).toBe("Goal");

    localStorage.clear();
    const many = Array.from({ length: 6 }, (_, i) => ({ ...base, id: "m" + i, title: "Many " + i, status: "todo", parent_id: "goal" }));
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(query, "");
      query.dispatchEvent(new Event("input", { bubbles: true }));
    });
    send([tasks[0]!, ...many]);
    const toggle = host.querySelector(".column.todo .nested-toggle")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("6 subtasks");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
