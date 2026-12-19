// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

test("subtask and parent links route per task id and open the linked task", async () => {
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
  const host = document.createElement("div");
  const root = createRoot(host);
  const base = { status: "todo", session: null, artifacts: [], hooks: [], poll: null, question: null, description: "", depends_on: [], blocked_by: [], updated_at: new Date().toISOString() };
  const goal = { ...base, id: "aba220", title: "Goal" };
  const child = { ...base, id: "c1", title: "Child", parent_id: goal.id, status: "in_progress", assignee: "agent:781a4e" };
  const later = { ...base, id: "c2", title: "Later", parent_id: goal.id, status: "in_progress", depends_on: ["c1"], blocked_by: ["c1"] };
  try {
    await act(async () => root.render(<App />));
    act(() => stream.onmessage!(new MessageEvent("message", { data: JSON.stringify([goal, later, child]) })));
    act(() => host.querySelector<HTMLButtonElement>('.card[data-task-id="aba220"] .title')!.click());
    const link = host.querySelector<HTMLAnchorElement>(".detail .subtasks a")!;
    expect(link.getAttribute("href")).toBe("/tasks/c1");
    const rows = host.querySelectorAll(".detail ol.subtasks > li");
    expect([...rows].map(li => li.querySelector(".title")?.textContent)).toEqual(["Child", "Later"]);
    expect(rows[0]?.textContent).toContain("In progress");
    expect(rows[0]?.textContent).toContain("781a4e");
    expect(rows[0]?.textContent).toContain("#c1");
    expect(rows[0]?.textContent).toContain("active");
    expect(rows[1]?.querySelector(".reason")?.textContent).toBe("Queued · waiting for Child");
    expect(rows[1]?.querySelector(".reason a")?.getAttribute("href")).toBe("/tasks/c1");
    expect(rows[1]?.textContent).not.toContain("active");
    expect(rows[1]?.querySelector(".depends-on")?.textContent).toContain("after Child");
    expect(rows[1]?.querySelector(".depends-on a [title]")?.getAttribute("title")).toBe("Child");
    expect([...rows].every(li => li.querySelector(":scope > .title") && li.querySelector(":scope > .meta"))).toBe(true);
    expect(host.querySelector(".detail .child-progress")?.textContent).toContain("0/2 completed");
    act(() => rows[0]!.querySelector<HTMLButtonElement>(".depends-on button")!.click());
    act(() => rows[0]!.querySelector<HTMLInputElement>(".dependency-picker input")!.click());
    expect(posts).toEqual([{ url: "/api/tasks/c1/dependencies", body: { depends_on: ["c2"] } }]);
    expect(host.querySelector(".card .nested-child .badge")?.textContent).toBeUndefined();

    act(() => link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })));
    expect(location.pathname).toBe("/tasks/c1");
    expect(host.querySelector(".detail h2")?.textContent).toBe("Child");
    expect(host.querySelector(".card.selected .title")?.textContent).toBe("Child");

    const up = host.querySelector<HTMLAnchorElement>(".detail .parent a")!;
    expect(up.getAttribute("href")).toBe("/tasks/aba220");
    act(() => up.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })));
    expect(host.querySelector(".detail h2")?.textContent).toBe("Goal");

    const modified = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, metaKey: true });
    act(() => host.querySelector<HTMLAnchorElement>(".detail .subtasks a")!.dispatchEvent(modified));
    expect(modified.defaultPrevented).toBe(false);
    expect(host.querySelector(".detail h2")?.textContent).toBe("Goal");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
