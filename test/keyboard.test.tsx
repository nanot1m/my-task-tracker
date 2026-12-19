// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

test("J/K walk the cards, Enter opens, C creates, / searches, ⌘K opens the palette and focus returns on close", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { App } = await import("../web/src/App");
  HTMLElement.prototype.scrollTo = vi.fn();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); };
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let stream: EventSource;
  vi.stubGlobal("EventSource", class {
    constructor(url: string) { if (url === "/api/stream") stream = this as unknown as EventSource; }
    close() {}
  });
  vi.stubGlobal("fetch", (url: string) => {
    if (url === "/api/projects") return Promise.resolve(new Response(JSON.stringify([{ id: "p", name: "P", path: "/p" }])));
    return new Promise<Response>(() => {});
  });
  localStorage.setItem("tt.layout", JSON.stringify({ open: false, sidebarOpen: false }));
  const base = { session: null, artifacts: [], hooks: [], poll: null, question: null, description: "", parent_id: null, project_id: "p",
    assignee: null, waiting: false, pickup: null, position: 0, updated_at: new Date().toISOString() };
  const tasks = [
    { ...base, id: "a", title: "Alpha", status: "todo", position: 1 },
    { ...base, id: "b", title: "Beta", status: "todo", position: 2 },
    { ...base, id: "c", title: "Gamma", status: "in_progress", position: 1 },
  ];
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const card = (id: string) => host.querySelector<HTMLElement>(`.card[data-task-id="${id}"]`)!;
  const press = (key: string, init: KeyboardEventInit = {}, target: EventTarget = document.activeElement ?? window) =>
    act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })); });
  const palette = () => document.querySelector<HTMLDialogElement>("dialog.palette");
  const flush = () => act(async () => { await Promise.resolve(); });
  try {
    await act(async () => root.render(<App />));
    act(() => stream.onmessage!(new MessageEvent("message", { data: JSON.stringify(tasks) })));

    await press("j", {}, window);
    expect(document.activeElement).toBe(card("a"));
    await press("j");
    expect(document.activeElement).toBe(card("b"));
    await press("j");
    expect(document.activeElement).toBe(card("c"));
    await press("j");
    expect(document.activeElement).toBe(card("c"));
    await press("k");
    expect(document.activeElement).toBe(card("b"));

    await press("Enter");
    expect(location.pathname).toBe("/tasks/b");
    expect(host.querySelector(".detail")?.textContent).toContain("Beta");
    await press("Escape", {}, window);
    expect(host.querySelector(".detail")).toBeNull();

    const search = host.querySelector<HTMLInputElement>("#board-search")!;
    await press("/", {}, window);
    expect(document.activeElement).toBe(search);
    await press("j");
    expect(document.activeElement).toBe(search);
    await press("c");
    expect(host.querySelector("dialog.composer")?.hasAttribute("open")).toBe(false);

    card("a").focus();
    await press("c");
    const composer = host.querySelector<HTMLDialogElement>("dialog.composer")!;
    expect(composer.hasAttribute("open")).toBe(true);
    await press("j", {}, composer.querySelector("input")!);
    expect(host.querySelector(".card:focus")).toBeNull();
    act(() => composer.close());

    card("a").focus();
    await press("k", { metaKey: true });
    expect(palette()).not.toBeNull();
    const input = palette()!.querySelector("input")!;
    expect(document.activeElement).toBe(input);
    expect([...palette()!.querySelectorAll('[role="option"]')].map(o => o.textContent)).toContain("Gamma · #c");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "gamma");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const options = [...palette()!.querySelectorAll('[role="option"]')];
    expect(options.map(o => o.textContent)).toEqual(["Open taskGamma · #c"]);
    expect(options[0]!.getAttribute("aria-selected")).toBe("true");
    await press("Enter", {}, input);
    await flush();
    expect(palette()).toBeNull();
    expect(location.pathname).toBe("/tasks/c");
    expect(host.querySelector(".detail")?.textContent).toContain("Gamma");
    await press("Escape", {}, window);

    card("b").focus();
    await press("k", { ctrlKey: true });
    expect(palette()).not.toBeNull();
    await press("k", { metaKey: true }, palette()!.querySelector("input")!);
    expect(palette()).toBeNull();
    expect(document.activeElement).toBe(card("b"));
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    localStorage.clear();
    history.replaceState(null, "", "/");
  }
});
