// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

async function mount(width: number) {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  HTMLElement.prototype.scrollTo = vi.fn();
  HTMLElement.prototype.scrollIntoView = vi.fn();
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
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  history.replaceState(null, "", "/");
  const { App } = await import("../web/src/App");
  const base = { session: null, artifacts: [], hooks: [], poll: null, question: null, description: "", parent_id: null, project_id: "p",
    assignee: null, waiting: false, pickup: null, position: 0, updated_at: new Date().toISOString() };
  const tasks = [
    { ...base, id: "a", title: "Alpha", status: "todo", position: 1 },
    { ...base, id: "b", title: "Beta", status: "todo", position: 2 },
  ];
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<App />));
  act(() => stream.onmessage!(new MessageEvent("message", { data: JSON.stringify(tasks) })));
  const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>(".panel-tabs button")].find((b) => b.textContent === label)!;
  const click = (el: HTMLElement) => act(async () => { el.click(); });
  const stored = () => JSON.parse(localStorage.getItem("tt.layout")!);
  return { host, root, button, click, stored, pane: () => host.querySelector<HTMLElement>(".right-pane")! };
}

test("pinning both puts the task view left of the chat with a draggable divider and keeps the chat open across card changes", async () => {
  localStorage.setItem("tt.layout", JSON.stringify({ open: true, sidebarOpen: false, right: 800, tab: "chat" }));
  const { host, root, button, click, stored, pane } = await mount(1600);
  try {
    expect(host.querySelector(".task-pane")).toBeNull();
    await click(button("Pin both"));
    expect(pane().classList.contains("split")).toBe(true);
    const body = pane().querySelector(".panel-body")!;
    expect([...body.children].map((c) => c.className)).toEqual(["task-pane", "project-chat"]);
    expect(host.querySelector(".project-chat")!.hasAttribute("hidden")).toBe(false);
    const divider = host.querySelector<HTMLElement>('[aria-label="Resize task details"]')!;
    expect(divider.getAttribute("aria-valuenow")).toBe("400");
    expect(divider.getAttribute("aria-valuemin")).toBe("280");
    expect(divider.getAttribute("aria-valuemax")).toBe("519");
    expect(stored().pinned).toBe(true);

    await act(async () => { divider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true })); });
    expect(divider.getAttribute("aria-valuenow")).toBe("440");
    expect(stored().task).toBe(440);
    expect(host.querySelector<HTMLElement>(".layout")!.style.getPropertyValue("--task-w")).toBe("440px");
    for (let i = 0; i < 20; i++) await act(async () => { divider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true })); });
    expect(divider.getAttribute("aria-valuenow")).toBe("519");

    await click(host.querySelector<HTMLElement>('.card[data-task-id="a"] .title')!);
    expect(host.querySelector(".task-pane .detail")?.textContent).toContain("Alpha");
    expect(host.querySelector(".project-chat")!.hasAttribute("hidden")).toBe(false);
    await click(host.querySelector<HTMLElement>('.card[data-task-id="b"] .title')!);
    expect(host.querySelector(".task-pane .detail")?.textContent).toContain("Beta");
    expect(pane().classList.contains("split")).toBe(true);

    await click(button("Unpin"));
    expect(pane().classList.contains("split")).toBe(false);
    expect(host.querySelector(".task-pane .detail")?.textContent).toContain("Beta");
    expect(host.querySelector(".project-chat")!.hasAttribute("hidden")).toBe(true);
    expect(stored().pinned).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
  }
});

test("pinning at the default pane width widens the pane to fit both columns and persists it", async () => {
  localStorage.setItem("tt.layout", JSON.stringify({ open: true, sidebarOpen: true, right: 480, tab: "chat" }));
  const { host, root, button, click, stored, pane } = await mount(1600);
  try {
    expect(host.querySelector(".task-pane")).toBeNull();
    await click(button("Pin both"));
    expect(pane().classList.contains("split")).toBe(true);
    expect(host.querySelector(".task-pane")).not.toBeNull();
    expect(host.querySelector(".project-chat")!.hasAttribute("hidden")).toBe(false);
    expect(host.querySelector<HTMLElement>(".layout")!.style.getPropertyValue("--right-w")).toBe("561px");
    expect(stored()).toMatchObject({ pinned: true, right: 561, task: 280 });
    expect(button("Unpin")).toBeDefined();
    expect(host.querySelector(".toast")).toBeNull();

    const right = host.querySelector<HTMLElement>('[aria-label="Resize right"]')!;
    expect(right.getAttribute("aria-valuemin")).toBe("561");
    await act(async () => { right.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true })); });
    expect(right.getAttribute("aria-valuenow")).toBe("561");
    expect(pane().classList.contains("split")).toBe(true);

    await click(button("Unpin"));
    expect(pane().classList.contains("split")).toBe(false);
    expect(stored().right).toBe(561);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
  }
});

test("pinning in a window that cannot fit both columns keeps tabs and explains why", async () => {
  localStorage.setItem("tt.layout", JSON.stringify({ open: true, sidebarOpen: false, right: 480, tab: "chat" }));
  const { host, root, button, click, stored, pane } = await mount(880);
  try {
    await click(button("Pin both"));
    expect(pane().classList.contains("split")).toBe(false);
    expect(host.querySelector(".task-pane")).toBeNull();
    expect(host.querySelector(".project-chat")!.hasAttribute("hidden")).toBe(false);
    expect(host.querySelector(".toast")?.textContent).toContain("too narrow");
    expect(button("Unpin")).toBeDefined();
    expect(stored()).toMatchObject({ pinned: true, right: 480 });
    await click(button("Task"));
    expect(host.querySelector(".task-pane")).not.toBeNull();
    expect(host.querySelector(".project-chat")!.hasAttribute("hidden")).toBe(true);
    expect(button("Pin both")).toBeDefined();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
  }
});
