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
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const host = document.createElement("div");
  const root = createRoot(host);
  const base = { status: "todo", session: null, artifacts: [], poll: null, question: null, description: "", updated_at: new Date().toISOString() };
  const goal = { ...base, id: "aba220", title: "Goal" };
  const child = { ...base, id: "c1", title: "Child", parent_id: goal.id, status: "in_progress", assignee: "agent:781a4e" };
  try {
    await act(async () => root.render(<App />));
    act(() => stream.onmessage!(new MessageEvent("message", { data: JSON.stringify([goal, child]) })));
    act(() => host.querySelector<HTMLButtonElement>(".card .title")!.click());
    const link = host.querySelector<HTMLAnchorElement>(".detail .subtasks a")!;
    expect(link.getAttribute("href")).toBe("/tasks/c1");
    expect(host.querySelector(".detail .subtasks li")?.textContent).toContain("In progress");
    expect(host.querySelector(".detail .subtasks li")?.textContent).toContain("781a4e");
    expect(host.querySelector(".detail .subtasks li")?.textContent).toContain("#c1");
    expect(host.querySelector(".detail .child-progress")?.textContent).toContain("0/1 completed");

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
