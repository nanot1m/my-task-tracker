// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

test("cards reorder by positional drop with an indicator and by alt+arrow keys", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { App } = await import("../web/src/App");
  HTMLElement.prototype.scrollTo = vi.fn();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let stream: EventSource;
  vi.stubGlobal("EventSource", class {
    constructor(url: string) { if (url === "/api/stream") stream = this as unknown as EventSource; }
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
  const base = { session: null, artifacts: [], poll: null, question: null, description: "", parent_id: null, project_id: "p",
    assignee: null, waiting: false, pickup: null, position: 0, updated_at: new Date().toISOString() };
  const tasks = [
    { ...base, id: "a", title: "A", status: "todo", position: 1 },
    { ...base, id: "b", title: "B", status: "todo", position: 2 },
    { ...base, id: "c", title: "C", status: "todo", position: 3 },
    { ...base, id: "d", title: "D", status: "backlog", position: 1 },
  ];
  const host = document.createElement("div");
  const root = createRoot(host);
  // Stack the cards 100px apart so the pointer position selects a slot.
  HTMLElement.prototype.getBoundingClientRect = function () {
    const ids = [...this.parentElement!.querySelectorAll("[data-task-id]")];
    const i = ids.indexOf(this);
    return { top: i * 100, height: 80, bottom: i * 100 + 80, left: 0, right: 200, width: 200, x: 0, y: i * 100, toJSON() {} } as DOMRect;
  };
  const fire = (el: Element, type: string, clientY: number, id: string) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientY }) as MouseEvent & { dataTransfer: unknown };
    e.dataTransfer = { getData: () => id, setData() {}, types: ["text/task-id"], dropEffect: "move" };
    el.dispatchEvent(e);
  };
  // The server's snapshot after each move confirms it; here the order never changes, so the card snaps back.
  const confirm = (snapshot = tasks) => act(async () => stream.onmessage!(new MessageEvent("message", { data: JSON.stringify(snapshot) })));
  const drop = async (column: Element, clientY: number, id: string) => {
    await act(async () => fire(column.querySelector(".cards")!, "dragover", clientY, id));
    await act(async () => fire(column, "drop", clientY, id));
  };
  try {
    await act(async () => root.render(<App />));
    await confirm();
    const todo = host.querySelector(".column.todo")!;
    const order = () => [...todo.querySelectorAll(".card .title")].map(el => el.textContent);
    expect(order()).toEqual(["A", "B", "C"]);

    // Hover the lower half of A: the line sits before B.
    await act(async () => fire(todo.querySelector(".cards")!, "dragover", 70, "c"));
    const cards = todo.querySelector(".cards")!;
    expect([...cards.children].map(el => el.className.split(" ")[0])).toEqual(["card", "drop-line", "card", "card"]);
    await act(async () => fire(todo, "drop", 70, "c"));
    expect(posts.pop()).toEqual({ url: "/api/tasks/c/move", body: { before: "b" } });
    expect(todo.querySelector(".drop-line")).toBeNull();
    // The card takes its slot before the server answers.
    expect(order()).toEqual(["A", "C", "B"]);
    await confirm();
    expect(order()).toEqual(["A", "B", "C"]);

    // Dropping below the last card goes to the bottom; dropping where the card already is does nothing.
    await drop(todo, 500, "a");
    expect(posts.pop()).toEqual({ url: "/api/tasks/a/move", body: { before: null } });
    expect(order()).toEqual(["B", "C", "A"]);
    await confirm();
    await drop(todo, 30, "a");
    expect(posts).toEqual([]);

    // Keyboard: alt+down on B puts it after C; alt+up on A at the top is a no-op.
    const b = todo.querySelector<HTMLElement>('[data-task-id="b"]')!;
    await act(async () => { b.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true })); });
    expect(posts.pop()).toEqual({ url: "/api/tasks/b/move", body: { before: null } });
    await confirm();
    await act(async () => { b.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true })); });
    expect(posts.pop()).toEqual({ url: "/api/tasks/b/move", body: { before: "a" } });
    await confirm();
    const a = todo.querySelector<HTMLElement>('[data-task-id="a"]')!;
    await act(async () => { a.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true })); });
    await act(async () => { a.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
    expect(posts).toEqual([]);

    // Cross-column drop lands at the pointer slot and shows there immediately.
    await drop(todo, 150, "d");
    expect(posts.pop()).toEqual({ url: "/api/tasks/d/move", body: { status: "todo", before: "c" } });
    expect(order()).toEqual(["A", "B", "D", "C"]);
    expect(host.querySelector(".column.backlog .card")).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

test("nested subtask rows take positional drops and alt+arrow keys among their siblings", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { App } = await import("../web/src/App");
  HTMLElement.prototype.scrollTo = vi.fn();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let stream: EventSource;
  vi.stubGlobal("EventSource", class {
    constructor(url: string) { if (url === "/api/stream") stream = this as unknown as EventSource; }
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
  const base = { session: null, artifacts: [], poll: null, question: null, description: "", parent_id: null, project_id: "p",
    assignee: null, waiting: false, pickup: null, position: 0, updated_at: new Date().toISOString() };
  const tasks = [
    { ...base, id: "goal", title: "Goal", status: "todo", position: 1 },
    { ...base, id: "x", title: "X", status: "todo", position: 2, parent_id: "goal" },
    { ...base, id: "y", title: "Y", status: "todo", position: 3, parent_id: "goal" },
    { ...base, id: "z", title: "Z", status: "todo", position: 4, parent_id: "goal" },
  ];
  const host = document.createElement("div");
  const root = createRoot(host);
  // Every row with a task id is stacked 100px apart in document order.
  HTMLElement.prototype.getBoundingClientRect = function () {
    const ids = [...host.querySelectorAll(".column.todo [data-task-id]")];
    const i = ids.indexOf(this);
    return { top: i * 100, height: 80, bottom: i * 100 + 80, left: 0, right: 200, width: 200, x: 0, y: i * 100, toJSON() {} } as DOMRect;
  };
  const fire = (el: Element, type: string, clientY: number, id: string) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientY }) as MouseEvent & { dataTransfer: unknown };
    e.dataTransfer = { getData: () => id, setData() {}, types: ["text/task-id"], dropEffect: "move" };
    el.dispatchEvent(e);
  };
  try {
    await act(async () => root.render(<App />));
    act(() => stream.onmessage!(new MessageEvent("message", { data: JSON.stringify(tasks) })));
    const todo = host.querySelector(".column.todo")!;
    expect([...todo.querySelectorAll("[data-task-id]")].map(el => el.getAttribute("data-task-id"))).toEqual(["goal", "x", "y", "z"]);

    // Hover the lower half of X: the line sits inside the nested list before Y.
    await act(async () => fire(todo.querySelector(".cards")!, "dragover", 170, "z"));
    expect([...todo.querySelector(".nested-list")!.children].map(el => el.className.split(" ")[0])).toEqual(["nested-child", "drop-line", "nested-child", "nested-child"]);
    expect(todo.querySelectorAll(".drop-line").length).toBe(1);
    await act(async () => fire(todo, "drop", 170, "z"));
    expect(posts.pop()).toEqual({ url: "/api/tasks/z/move", body: { before: "y" } });
    expect([...todo.querySelectorAll("[data-task-id]")].map(el => el.getAttribute("data-task-id"))).toEqual(["goal", "x", "z", "y"]);
    await act(async () => stream.onmessage!(new MessageEvent("message", { data: JSON.stringify(tasks) })));

    // Keyboard: alt+down on X puts it after Y; alt+down on Z and alt+up on X are no-ops.
    const x = todo.querySelector<HTMLElement>('li[data-task-id="x"]')!;
    expect(x.tabIndex).toBe(0);
    await act(async () => { x.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true })); });
    expect(posts.pop()).toEqual({ url: "/api/tasks/x/move", body: { before: "z" } });
    await act(async () => stream.onmessage!(new MessageEvent("message", { data: JSON.stringify(tasks) })));
    const z = todo.querySelector<HTMLElement>('li[data-task-id="z"]')!;
    await act(async () => { z.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true })); });
    await act(async () => { x.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true })); });
    expect(posts).toEqual([]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
