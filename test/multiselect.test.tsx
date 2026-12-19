// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

test("cards multi-select by modifier click, marquee and shift+arrows, and bulk actions hit the existing endpoints", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { App } = await import("../web/src/App");
  HTMLElement.prototype.scrollTo = vi.fn();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("confirm", vi.fn(() => true));
  let stream: EventSource;
  vi.stubGlobal("EventSource", class {
    constructor(url: string) { if (url === "/api/stream") stream = this as unknown as EventSource; }
    close() {}
  });
  const posts: { url: string; body: unknown }[] = [];
  const deletes: string[] = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.method === "DELETE") { deletes.push(url); return Promise.resolve(new Response("{}", { status: 200 })); }
    if (init?.method === "POST") {
      posts.push({ url, body: JSON.parse(String(init.body)) });
      if (url === "/api/tasks/b/status") return new Promise((r) => setTimeout(() => r(new Response(JSON.stringify({ error: "nope" }), { status: 400 })), 50));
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
  // Cards stack 100px apart within their column; columns sit side by side 300px apart.
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains("board")) return { top: 0, height: 800, bottom: 800, left: 0, right: 1000, width: 1000, x: 0, y: 0, toJSON() {} } as DOMRect;
    const column = this.closest(".column");
    const ids = [...(column?.querySelectorAll("[data-task-id]") ?? [])];
    const i = ids.indexOf(this);
    const x = column?.classList.contains("backlog") ? 0 : 300;
    return { top: i * 100, height: 80, bottom: i * 100 + 80, left: x, right: x + 200, width: 200, x, y: i * 100, toJSON() {} } as DOMRect;
  };
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const card = (id: string) => host.querySelector<HTMLElement>(`[data-task-id="${id}"]`)!;
  const pickedIds = () => [...host.querySelectorAll<HTMLElement>(".card.picked")].map(el => el.dataset.taskId);
  const click = async (el: Element, init: MouseEventInit = {}) => act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init })); });
  const bar = () => document.querySelector<HTMLElement>(".bulk-bar");
  const button = (text: string) => [...bar()!.querySelectorAll("button")].find(b => b.textContent?.trim().startsWith(text))!;
  const menuButton = async (text: string) => {
    await click(bar()!.querySelector('[aria-label="More actions for selection"]')!);
    return [...document.querySelectorAll<HTMLButtonElement>(".bulk-menu button")].find(b => b.textContent?.trim().startsWith(text))!;
  };
  const flush = async () => { for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); }); };
  const pointer = (type: string, x: number, y: number, target: EventTarget = window, init: PointerEventInit = {}) =>
    act(async () => { target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...init })); });
  try {
    await act(async () => root.render(<App />));
    act(() => stream.onmessage!(new MessageEvent("message", { data: JSON.stringify(tasks) })));
    expect(bar()).toBeNull();

    // Plain click selects one; cmd+click toggles; shift+click ranges within the column.
    await click(card("a"));
    expect(pickedIds()).toEqual(["a"]);
    // A single pick keeps the card's own actions; the floating bar needs two or more.
    expect(bar()).toBeNull();
    await click(card("c").querySelector(".title")!, { shiftKey: true });
    expect(pickedIds()).toEqual(["a", "b", "c"]);
    await click(card("b"), { metaKey: true });
    expect(pickedIds()).toEqual(["a", "c"]);
    await click(card("b"), { ctrlKey: true });
    expect(pickedIds()).toEqual(["a", "b", "c"]);
    expect(bar()!.querySelector(".selection-count")!.textContent).toBe("3 selected");
    // Cards a..c span y 0..280 at x 300..500: no room above inside the board, so the bar sits centred below the group.
    expect(bar()!.dataset.placement).toBe("bottom");
    expect(bar()!.style.top).toBe("284px");
    expect(bar()!.style.left).toBe("400px");
    expect(document.body.contains(bar())).toBe(true);
    expect(host.querySelector(".toolbar .bulk-bar")).toBeNull();
    // Clicks on card controls do not change the selection; the card moves at once and comes back when the server refuses.
    await click(card("b").querySelector("button.move")!);
    expect(card("b").closest(".column")!.classList.contains("backlog")).toBe(true);
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    expect(card("b").closest(".column")!.classList.contains("todo")).toBe(true);
    expect(host.querySelector(".toast")!.textContent).toContain("Could not move the task: nope");
    expect(pickedIds()).toEqual(["a", "b", "c"]);
    posts.length = 0;

    // Escape clears.
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(pickedIds()).toEqual([]);
    expect(bar()).toBeNull();

    // Shift+arrows extend from the focused card and move focus along.
    await click(card("b"));
    await act(async () => { card("b").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true })); });
    expect(pickedIds()).toEqual(["b", "c"]);
    expect(document.activeElement).toBe(card("c"));
    await act(async () => { card("c").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true })); });
    expect(pickedIds()).toEqual(["b", "c"]);
    expect(posts).toEqual([]);

    // Marquee from empty board space over the Todo column's first two cards; a drag that starts on a card is ignored.
    const board = host.querySelector(".board")!;
    await pointer("pointerdown", 250, 10, board);
    await pointer("pointermove", 350, 150);
    expect(host.querySelector(".marquee")).not.toBeNull();
    expect(pickedIds()).toEqual(["a", "b"]);
    await pointer("pointerup", 350, 150);
    expect(host.querySelector(".marquee")).toBeNull();
    expect(pickedIds()).toEqual(["a", "b"]);
    await pointer("pointerdown", 310, 10, card("a"));
    await pointer("pointermove", 320, 500);
    await pointer("pointerup", 320, 500);
    expect(host.querySelector(".marquee")).toBeNull();
    expect(pickedIds()).toEqual(["a", "b"]);
    // A plain click on empty space clears.
    await pointer("pointerdown", 250, 10, board);
    await pointer("pointerup", 250, 10);
    expect(pickedIds()).toEqual([]);

    // Bulk move via the menu goes through /move for each card not already there.
    await click(card("a"));
    await click(card("d"), { metaKey: true });
    // The anchor spans both columns (x 0..500); the bar re-centres on the new selection.
    expect(bar()!.style.left).toBe("250px");
    const select = bar()!.querySelector<HTMLSelectElement>("select")!;
    select.value = "todo";
    await act(async () => { select.dispatchEvent(new Event("change", { bubbles: true })); });
    await flush();
    expect(posts).toEqual([{ url: "/api/tasks/d/move", body: { status: "todo", before: null } }]);
    posts.length = 0;

    // Ready / Back to backlog / Take / Cancel apply to the eligible subset with a single confirmation for Cancel.
    await click(button("Ready"));
    await flush();
    expect(posts).toEqual([{ url: "/api/tasks/d/status", body: { status: "todo" } }]);
    posts.length = 0;
    await click(button("Back to backlog"));
    await flush();
    expect(posts).toEqual([{ url: "/api/tasks/a/status", body: { status: "backlog" } }]);
    posts.length = 0;
    await click(button("Take"));
    await flush();
    expect(posts.map(p => p.url)).toEqual(["/api/tasks/a/claim", "/api/tasks/d/claim"]);
    posts.length = 0;
    await click(button("Run"));
    await flush();
    expect(posts).toEqual([{ url: "/api/tasks/a/launch", body: { agent: "claude" } }, { url: "/api/tasks/d/launch", body: { agent: "claude" } }]);
    posts.length = 0;
    await click(await menuButton("Cancel"));
    await flush();
    expect(document.querySelector(".bulk-menu")).toBeNull();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(posts).toEqual([{ url: "/api/tasks/a/status", body: { status: "cancelled" } }, { url: "/api/tasks/d/status", body: { status: "cancelled" } }]);
    posts.length = 0;
    vi.mocked(confirm).mockClear();
    const del = await menuButton("Delete");
    expect(del.classList.contains("danger")).toBe(true);
    await click(del);
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(deletes).toEqual(["/api/tasks/a", "/api/tasks/d"]);
    expect(pickedIds()).toEqual([]);

    // Dragging a selected card carries the whole group; the drop moves every card to the pointer slot.
    await click(card("b"));
    await click(card("c"), { shiftKey: true });
    const data = new Map<string, string>();
    const transfer = { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? "", get types() { return [...data.keys()]; }, dropEffect: "move", effectAllowed: "" };
    const fire = (el: Element, type: string, clientY: number) => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientY }) as MouseEvent & { dataTransfer: unknown };
      e.dataTransfer = transfer;
      el.dispatchEvent(e);
    };
    const backlog = host.querySelector(".column.backlog")!;
    await act(async () => fire(card("b"), "dragstart", 0));
    expect(JSON.parse(data.get("text/task-ids")!)).toEqual(["b", "c"]);
    await act(async () => fire(backlog.querySelector(".cards")!, "dragover", 30));
    await act(async () => fire(backlog, "drop", 30));
    await flush();
    expect(posts).toEqual([
      { url: "/api/tasks/b/move", body: { status: "backlog", before: "d" } },
      { url: "/api/tasks/c/move", body: { status: "backlog", before: "d" } },
    ]);
    posts.length = 0;
    // Clear in the overflow menu empties the selection.
    await click(await menuButton("Clear"));
    expect(bar()).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
