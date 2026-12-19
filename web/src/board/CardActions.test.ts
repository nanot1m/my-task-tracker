// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import React, { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
vi.hoisted(() => vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} })));
import { Card } from "./Card";
import type { Task } from "../types";

const url = "https://github.com/org/repo/pull/42";

test("review completion keeps the closed PR and confirms before leaving an open PR", async () => {
  vi.stubGlobal("React", React);
  const post = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", post);
  const confirm = vi.fn().mockReturnValue(false);
  vi.stubGlobal("confirm", confirm);
  const el = document.createElement("div");
  const root = createRoot(el);
  function render(state: string, status = "in_review") {
    const task = { id: "abc", title: "Review", status, session: null, poll: null, question: null, assignee: null,
      artifacts: [{ url, pr: { state, checks: { state: "none" } } }] } as Task;
    flushSync(() => root.render(createElement(Card, { task, parents: new Map(), selected: false, onSelect: vi.fn() })));
  }
  const finish = () => [...el.querySelectorAll("button")].find(b => b.textContent === "Done")!.click();
  // The button stays disabled until the request settles.
  const settle = () => new Promise((r) => setTimeout(r));
  try {
    render("open");
    expect(el.textContent).toContain("Merge PR");
    finish();
    expect(confirm).toHaveBeenCalledOnce();
    expect(post).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    finish();
    await Promise.resolve();
    expect([...el.querySelectorAll("button")].find(b => b.textContent === "Done")!.disabled).toBe(true);
    await settle();
    render("closed");
    expect(el.textContent).not.toContain("Merge PR");
    finish();
    await settle();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledTimes(2);
    for (const [path, options] of post.mock.calls) {
      expect(path).toBe("/api/tasks/abc/status");
      expect(JSON.parse(options.body)).toEqual({ status: "done" });
    }
    render("closed", "done");
    expect(el.textContent).toContain("Closed");
    expect(el.querySelector("a")?.href).toBe(url);
    expect([...el.querySelectorAll("button")].map(b => b.textContent)).not.toContain("Done");
  } finally {
    root.unmount();
    vi.unstubAllGlobals();
  }
});
