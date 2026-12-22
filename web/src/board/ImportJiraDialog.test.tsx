// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { JiraIssue } from "../types";
import { visibleIssues } from "./ImportJiraDialog";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => vi.unstubAllGlobals());

// React tracks the value property, so a plain assignment would not reach the onChange handler.
const typeInto = (el: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
};

const issue = (key: string, fields: Partial<JiraIssue> = {}): JiraIssue => ({
  key, summary: `Summary ${key}`, description: `Body ${key}`, type: "Bug", type_icon: null, status: "To Do", status_category: "new", priority: "High", assignee: "Ann", reporter: null,
  labels: [], sprint: null, url: `https://acme.atlassian.net/browse/${key}`, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-02T00:00:00Z", task_id: null, ...fields,
});
const project = { id: "p1", name: "app", path: "/x", auto_merge: false, auto_resolve: true, reserve_chat_slot: false, auto_update_main: true, update_command: null, codex_model: null, default_workflow_id: null };

test("hides imported issues unless asked", () => {
  const all = [issue("A-1"), issue("A-2", { task_id: "t2" })];
  expect(visibleIssues(all, true).map((i) => i.key)).toEqual(["A-1"]);
  expect(visibleIssues(all, false).map((i) => i.key)).toEqual(["A-1", "A-2"]);
});

test("lists issues with key, status and priority, marks imported ones, selects all shown and imports the selection", async () => {
  const calls: { url: string; body?: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === "/api/projects/p1/jira") return new Response(JSON.stringify({ connected: true, site_url: "https://acme.atlassian.net", site_name: "Acme" }), { status: 200 });
    if (url.startsWith("/api/projects/p1/jira-issues")) return new Response(JSON.stringify({ site: "https://acme.atlassian.net", jql: "ORDER BY updated DESC", issues: [issue("A-1", { labels: ["ui"] }), issue("A-2", { task_id: "ab12" }), issue("A-3", { status: "Done", status_category: "done" })], next: "p2" }), { status: 200 });
    return new Response(JSON.stringify({ site: "https://acme.atlassian.net", jql: "", created: [{ id: "n1" }, { id: "n3" }], skipped: [] }), { status: 200 });
  }));
  const { ImportJiraDialog } = await import("./ImportJiraDialog");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onClose = vi.fn();
  const onOpenTask = vi.fn();
  await act(async () => root.render(<ImportJiraDialog project={project} open onClose={onClose} onOpenTask={onOpenTask} />));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  try {
    expect(calls[0]!.url).toBe("/api/projects/p1/jira");
    expect(calls[1]!.url).toBe("/api/projects/p1/jira-issues?");
    const rows = () => [...host.querySelectorAll<HTMLLIElement>(".issue-row")];
    expect(rows().map((r) => r.querySelector(".jira-key")!.textContent)).toEqual(["A-1", "A-3"]);
    expect(rows()[1]!.querySelector(".jira-status")!.className).toContain("done");
    expect(rows()[0]!.textContent).toContain("High");
    expect(host.querySelector(".jira-more button")!.textContent).toBe("Load more");
    expect(host.querySelector(".issue-select-all")!.textContent).toContain("2 shown · 0 selected");
    const unimported = host.querySelector<HTMLInputElement>(".issue-filters .issue-toggle input")!;
    await act(async () => unimported.click());
    expect(rows().map((r) => r.querySelector(".jira-key")!.textContent)).toEqual(["A-1", "A-2", "A-3"]);
    expect(rows()[1]!.querySelector<HTMLInputElement>("input")!.disabled).toBe(true);
    await act(async () => rows()[1]!.querySelector<HTMLButtonElement>(".issue-imported")!.click());
    expect(onOpenTask).toHaveBeenCalledWith("ab12");
    await act(async () => host.querySelector<HTMLInputElement>(".issue-select-all input")!.click());
    expect(host.querySelector(".issue-select-all")!.textContent).toContain("2 selected");
    const [, commentBox] = host.querySelectorAll<HTMLInputElement>(".composer-options .issue-toggle input");
    await act(async () => commentBox!.click());
    const transition = host.querySelector<HTMLInputElement>("input[aria-label='Transition to']")!;
    await act(async () => typeInto(transition, "Done"));
    await act(async () => host.querySelector<HTMLButtonElement>("button.primary")!.click());
    await act(async () => { await Promise.resolve(); });
    expect(calls.at(-1)).toEqual({ url: "/api/projects/p1/import-jira", body: { keys: ["A-1", "A-3"], status: "backlog", comment: true, transition: "Done" } });
    expect(onClose).toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("sends quick filters and the JQL box as query parameters", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    urls.push(url);
    if (url === "/api/projects/p1/jira") return new Response(JSON.stringify({ connected: true, site_url: "https://acme.atlassian.net", site_name: "Acme" }), { status: 200 });
    return new Response(JSON.stringify({ site: "", jql: "", issues: [], next: null }), { status: 200 });
  }));
  const { ImportJiraDialog } = await import("./ImportJiraDialog");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<ImportJiraDialog project={project} open onClose={() => {}} onOpenTask={() => {}} />));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  try {
    const type = (label: string, value: string) => act(async () => typeInto(host.querySelector<HTMLInputElement>(`[aria-label='${label}']`)!, value));
    await type("JQL", "labels = ui");
    await type("Jira project", "APP");
    await act(async () => { const el = host.querySelector<HTMLSelectElement>("[aria-label='Status category']")!; el.value = "indeterminate"; el.dispatchEvent(new Event("change", { bubbles: true })); });
    await act(async () => { vi.advanceTimersByTime(500); });
    const q = new URL(urls.at(-1)!, "http://x").searchParams;
    expect(Object.fromEntries(q)).toEqual({ jql: "labels = ui", project: "APP", status_category: "indeterminate" });
  } finally { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); }
});

test("points at project settings when the project is not connected to Jira", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ connected: false, pending: false, site_url: null, site_name: null, account: null }), { status: 200 })));
  const { ImportJiraDialog } = await import("./ImportJiraDialog");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<ImportJiraDialog project={project} open onClose={() => {}} onOpenTask={() => {}} />));
  await act(async () => { await Promise.resolve(); });
  try {
    expect(host.querySelector("[role=alert]")!.textContent).toContain("Jira is not connected for app. Connect it under project settings");
    expect(host.querySelector(".issue-filters")).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
