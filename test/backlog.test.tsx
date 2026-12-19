// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

test("Backlog precedes Todo, Todo explains pickup, and dropping queued work on Backlog cancels it", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { App } = await import("../web/src/App");
  const { TOOLTIP_DELAY } = await import("../web/src/ui");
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
  const host = document.createElement("div");
  const root = createRoot(host);
  const base = { session: null, artifacts: [], hooks: [], poll: null, question: null, description: "", parent_id: null, project_id: "p",
    assignee: null, waiting: false, pickup: null, slot: null, depends_on: [], blocked_by: [], updated_at: new Date().toISOString() };
  const tasks = [
    { ...base, id: "idea", title: "Idea", status: "backlog" },
    { ...base, id: "ready", title: "Ready", status: "todo", pickup: "ready for automatic pickup" },
    { ...base, id: "held", title: "Held", status: "todo", assignee: "human:tim" },
    { ...base, id: "queued", title: "Queued", status: "in_progress", waiting: true },
  ];
  try {
    await act(async () => root.render(<App />));
    act(() => stream.onmessage!(new MessageEvent("message", { data: JSON.stringify(tasks) })));
    const titles = [...host.querySelectorAll(".column .col-title")].map(el => el.textContent);
    expect(titles.slice(0, 3)).toEqual(["Backlog", "Todo", "In progress"]);
    const todo = host.querySelector(".column.todo")!;
    expect(todo.querySelector(".col-hint")).toBeNull();
    const tipBtn = todo.querySelector("h2 .info-tip-btn")!;
    vi.useFakeTimers();
    act(() => { tipBtn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    expect(document.querySelector("[role=tooltip]")).toBeNull();
    act(() => { vi.advanceTimersByTime(TOOLTIP_DELAY); });
    const tip = document.getElementById(tipBtn.getAttribute("aria-describedby")!)!;
    expect(tip.getAttribute("role")).toBe("tooltip");
    expect(tip.textContent).toContain("start an agent automatically");
    act(() => { tipBtn.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })); });
    expect(document.getElementById("col-hint-todo")).toBeNull();
    act(() => { host.querySelector(".column.backlog .info-tip-btn")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    act(() => { vi.advanceTimersByTime(TOOLTIP_DELAY); });
    const hint = document.querySelector<HTMLElement>("[role=tooltip]")!;
    expect(hint.textContent).toContain("Nothing here starts on its own");
    expect(hint.parentElement).toBe(document.body);
    act(() => { host.querySelector(".column.backlog .info-tip-btn")!.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })); });
    const toggle = host.querySelector(".column.todo .column-toggle")!;
    expect(toggle.hasAttribute("title")).toBe(false);
    act(() => { host.querySelector(".column.todo .col-chevron")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    act(() => { vi.advanceTimersByTime(TOOLTIP_DELAY); });
    expect(document.querySelector("[role=tooltip]")?.textContent).toBe("Collapse Todo");
    act(() => { host.querySelector(".column.todo .col-chevron")!.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })); });
    expect(document.querySelector("[role=tooltip]")).toBeNull();
    vi.useRealTimers();
    expect(todo.querySelector(".card .pickup.ready")?.textContent).toContain("ready for automatic pickup");
    expect(todo.querySelector(".card .pickup.human")?.textContent).toContain("tim will do this · no automatic pickup");
    expect(host.querySelector(".column.backlog .card .pickup")).toBeNull();
    expect(host.querySelector(".column.backlog .card .launch")).not.toBeNull();
    expect(host.querySelector('.toolbar select[aria-label="Filter by status"]')).toBeNull();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Filter"]')!.click());
    const filter = document.querySelector<HTMLSelectElement>('select[aria-label="Filter by status"]')!;
    expect([...filter.options].map(o => o.value)).toContain("backlog");
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Filter"]')!.click());

    const dataTransfer = { getData: () => "queued", types: ["text/task-id"], dropEffect: "move" } as unknown as DataTransfer;
    const backlog = host.querySelector(".column.backlog")!;
    await act(async () => {
      const drop = new Event("drop", { bubbles: true, cancelable: true }) as Event & { dataTransfer: DataTransfer };
      drop.dataTransfer = dataTransfer;
      backlog.dispatchEvent(drop);
    });
    expect(posts).toEqual([{ url: "/api/tasks/queued/move", body: { status: "backlog", before: null } }]);
    posts.length = 0;

    const backlogCard = backlog.querySelector<HTMLElement>(".card")!;
    await act(async () => backlogCard.querySelector<HTMLButtonElement>("button.move")!.click());
    expect(posts).toEqual([{ url: "/api/tasks/idea/status", body: { status: "todo" } }]);
    posts.length = 0;
    const cards = [...todo.querySelectorAll<HTMLElement>(".card")];
    expect(cards.find(c => c.textContent?.includes("Held"))?.querySelector("button.move")).toBeNull();
    const readyCard = cards.find(c => c.textContent?.includes("Ready"))!;
    expect(readyCard.querySelector("button.move")?.textContent).toContain("Back to backlog");
    await act(async () => {
      readyCard.focus();
      readyCard.dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true }));
    });
    expect(posts).toEqual([{ url: "/api/tasks/ready/status", body: { status: "backlog" } }]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
