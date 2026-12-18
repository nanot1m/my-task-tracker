// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

class FakeSource {
  onmessage: ((m: { data: string }) => void) | null = null;
  close() {}
}

let queue = [{ id: "q1", text: "first" }, { id: "q2", text: "second" }];
let calls: { url: string; method: string }[] = [];
const json = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) });

beforeEach(() => {
  calls = [];
  queue = [{ id: "q1", text: "first" }, { id: "q2", text: "second" }];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", FakeSource);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET" });
    if (init?.method === "DELETE") { queue = queue.filter((q) => !url.endsWith(q.id)); return json({ ok: true }); }
    if (url.endsWith("/planner")) return json({ agent: "claude", model: "", busy: true });
    if (url.endsWith("/queue")) return json(queue);
    if (url.endsWith("/codex-models")) return json([]);
    return json([{ type: "user", id: "u0", text: "hello" }]);
  }));
  HTMLElement.prototype.scrollTo = vi.fn();
});
afterEach(() => vi.unstubAllGlobals());

async function mount() {
  const { ChatPanel } = await import("../web/src/chat/ChatPanel");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<ChatPanel project={{ id: "p1", name: "Demo" }} />));
  return { host, unmount: () => act(() => root.unmount()) };
}

const bubbles = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>(".msg.queued")];
const deletes = () => calls.filter((c) => c.method === "DELETE").map((c) => c.url);

test("the × on a queued bubble removes it immediately and deletes it from the queue", async () => {
  const { host, unmount } = await mount();
  expect(bubbles(host).map((b) => b.textContent)).toEqual(["firstQueued", "secondQueued"]);
  await act(async () => bubbles(host)[0]!.querySelector<HTMLButtonElement>("button.x")!.click());
  expect(bubbles(host).map((b) => b.textContent)).toEqual(["secondQueued"]);
  expect(deletes()).toEqual(["/api/projects/p1/chat/queue/q1"]);
  unmount();
});

test("Backspace or Delete on a focused queued bubble removes it", async () => {
  const { host, unmount } = await mount();
  const [first, second] = bubbles(host);
  await act(async () => { first!.focus(); first!.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true })); });
  await act(async () => { second!.focus(); second!.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })); });
  expect(bubbles(host)).toEqual([]);
  expect(deletes()).toEqual(["/api/projects/p1/chat/queue/q1", "/api/projects/p1/chat/queue/q2"]);
  unmount();
});

test("the context menu offers removal", async () => {
  const { host, unmount } = await mount();
  await act(async () => bubbles(host)[1]!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 })));
  const item = document.querySelector<HTMLButtonElement>('[role="menu"] [role="menuitem"]')!;
  expect(item.textContent).toBe("Remove from queue");
  await act(async () => item.click());
  expect(bubbles(host).map((b) => b.textContent)).toEqual(["firstQueued"]);
  expect(deletes()).toEqual(["/api/projects/p1/chat/queue/q2"]);
  expect(document.querySelector('[role="menu"]')).toBeNull();
  unmount();
});
