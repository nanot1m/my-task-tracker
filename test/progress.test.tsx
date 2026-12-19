// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

test("stream updates a three-child goal on the board and in open details", async () => {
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
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const host = document.createElement("div");
  const root = createRoot(host);
  const goal = { id: "aba220", title: "Goal", status: "todo", session: null,
    artifacts: [], hooks: [], poll: null, question: null, description: "", updated_at: new Date().toISOString() };
  const emit = (updates: object[]) => act(() => {
    const children = updates.map((update, i) => ({ ...goal, parent_id: goal.id, id: String(i), title: "Child", ...update }));
    stream.onmessage!(new MessageEvent("message", { data: JSON.stringify([goal, ...children]) }));
  });
  try {
    await act(async () => root.render(<App />));
    emit([{ waiting: true }, { status: "in_progress" }, { status: "blocked", question: "Approve?" }]);
    act(() => host.querySelector<HTMLButtonElement>(".card .title")!.click());
    function check(expected: string) {
      for (const selector of [".card", ".detail"]) {
        const el = host.querySelector(selector + " .child-progress")!;
        expect(el.textContent + " " + el.querySelector("[title]")?.getAttribute("title")).toContain(expected);
      }
    }
    check("0/3 completed · 1 queued for slot · 1 active · 1 blocked on input");
    check("waiting on 3 of 3 subtasks");
    check("Run schedules the ready subtasks");
    expect(host.querySelector(".subtasks")?.textContent).toContain("Approve?");
    const done = { status: "done" };
    emit([done, done, { status: "cancelled" }]);
    check("2/3 completed · 1 cancelled");
    emit([done, done, done]);
    check("3/3 completed");
    check("Final verification · ready");
    check("Run starts the verification session");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
