// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Issue } from "../types";
import { EMPTY_FILTERS, filterIssues } from "./ImportIssuesDialog";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => vi.unstubAllGlobals());

const issue = (number: number, fields: Partial<Issue> = {}): Issue => ({
  number, title: `Issue ${number}`, body: `Body ${number}`, state: "open", url: `https://github.com/o/r/issues/${number}`, author: "ann",
  labels: [], assignees: [], milestone: null, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-02T00:00:00Z", task_id: null, ...fields,
});
const project = { id: "p1", name: "app", path: "/x", auto_merge: false, auto_resolve: true, reserve_chat_slot: false, auto_update_main: true, update_command: null, codex_model: null, default_workflow_id: null };

test("filters by text, labels, assignee, milestone, state and import status", () => {
  const all = [issue(1, { title: "Login", labels: ["bug"], assignees: ["bob"], milestone: "v1" }), issue(2, { state: "closed", task_id: "t2" }), issue(3, { body: "login slow", labels: ["bug", "perf"] })];
  expect(filterIssues(all, { ...EMPTY_FILTERS, text: "login" }).map((i) => i.number)).toEqual([1, 3]);
  expect(filterIssues(all, { ...EMPTY_FILTERS, labels: ["bug", "perf"] }).map((i) => i.number)).toEqual([3]);
  expect(filterIssues(all, { ...EMPTY_FILTERS, assignee: "bob" }).map((i) => i.number)).toEqual([1]);
  expect(filterIssues(all, { ...EMPTY_FILTERS, milestone: "v1" }).map((i) => i.number)).toEqual([1]);
  expect(filterIssues(all, { ...EMPTY_FILTERS, state: "all" }).map((i) => i.number)).toEqual([1, 3]);
  expect(filterIssues(all, { ...EMPTY_FILTERS, state: "all", unimported: false }).map((i) => i.number)).toEqual([1, 2, 3]);
});

test("lists issues, marks imported ones, selects all shown and imports the selection", async () => {
  const calls: { url: string; body?: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.startsWith("/api/projects/p1/issues")) return new Response(JSON.stringify({ repo: "o/r", issues: [issue(1, { labels: ["bug"] }), issue(2, { task_id: "ab12" }), issue(3)] }), { status: 200 });
    return new Response(JSON.stringify({ repo: "o/r", created: [{ id: "n1" }, { id: "n3" }], skipped: [] }), { status: 200 });
  }));
  const { ImportIssuesDialog } = await import("./ImportIssuesDialog");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onClose = vi.fn();
  const onOpenTask = vi.fn();
  await act(async () => root.render(<ImportIssuesDialog project={project} open onClose={onClose} onOpenTask={onOpenTask} />));
  await act(async () => { await Promise.resolve(); });
  try {
    expect(calls[0]!.url).toBe("/api/projects/p1/issues?state=open");
    const rows = () => [...host.querySelectorAll<HTMLLIElement>(".issue-row")];
    expect(rows().map((r) => r.querySelector(".issue-number")!.textContent)).toEqual(["#1", "#3"]);
    expect(host.querySelector(".issue-select-all")!.textContent).toContain("2 shown · 0 selected");
    const unimported = host.querySelector<HTMLInputElement>(".issue-filters input[type=checkbox]")!;
    await act(async () => unimported.click());
    expect(rows().map((r) => r.querySelector(".issue-number")!.textContent)).toEqual(["#1", "#2", "#3"]);
    expect(rows()[1]!.className).toContain("imported");
    expect(rows()[1]!.querySelector<HTMLInputElement>("input")!.disabled).toBe(true);
    await act(async () => rows()[1]!.querySelector<HTMLButtonElement>(".issue-imported")!.click());
    expect(onOpenTask).toHaveBeenCalledWith("ab12");
    await act(async () => host.querySelector<HTMLInputElement>(".issue-select-all input")!.click());
    expect(host.querySelector(".issue-select-all")!.textContent).toContain("2 selected");
    await act(async () => host.querySelector<HTMLInputElement>("input[title], .composer-options input[type=checkbox]")!.click());
    await act(async () => host.querySelector<HTMLButtonElement>("button.primary")!.click());
    await act(async () => { await Promise.resolve(); });
    expect(calls.at(-1)).toEqual({ url: "/api/projects/p1/import-issues", body: { ids: [1, 3], status: "todo", comment: false } });
    expect(onClose).toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
