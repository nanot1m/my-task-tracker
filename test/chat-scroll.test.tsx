// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const history = [
  { type: "user", text: "hello" },
  { type: "text", text: "hi there" },
];

let sources: FakeSource[] = [];
class FakeSource {
  onmessage: ((m: { data: string }) => void) | null = null;
  constructor(public url: string) { sources.push(this); }
  close() {}
  emit(e: unknown) { this.onmessage?.({ data: JSON.stringify(e) }); }
}

let observers: Array<{ el: Element; cb: (entries: ResizeObserverEntry[]) => void }> = [];
class FakeResizeObserver {
  constructor(private cb: (entries: ResizeObserverEntry[]) => void) {}
  observe(el: Element) { observers.push({ el, cb: this.cb }); }
  unobserve() {}
  disconnect() {}
}

const json = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) });

beforeEach(() => {
  sources = [];
  observers = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", FakeSource);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("fetch", vi.fn((url: string) => {
    if (url.endsWith("/planner")) return json({ agent: "claude", model: "", busy: false });
    if (url.endsWith("/queue")) return json([]);
    if (url.endsWith("/codex-models")) return json([]);
    return json(history);
  }));
  HTMLElement.prototype.scrollTo = vi.fn();
});
afterEach(() => vi.unstubAllGlobals());

const behaviors = () => (HTMLElement.prototype.scrollTo as ReturnType<typeof vi.fn>).mock.calls.map(([o]) => (o as ScrollToOptions).behavior);

async function mount() {
  const { Chat } = await import("../web/src/Chat");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Chat project={{ id: "p1", name: "Demo" }} />));
  return { host, unmount: () => act(() => root.unmount()) };
}

test("history and a revealed panel position instantly; only live messages animate", async () => {
  const { host, unmount } = await mount();
  expect(host.querySelectorAll(".msg").length).toBe(2);
  expect(behaviors().length).toBeGreaterThan(0);
  expect(behaviors().every((b) => b === "instant")).toBe(true);

  const log = host.querySelector(".chat-log") as HTMLElement;
  expect(observers.map((o) => o.el)).toContain(log);
  Object.defineProperty(log, "clientHeight", { value: 400, configurable: true });
  const before = behaviors().length;
  await act(async () => observers.forEach((o) => o.cb([])));
  expect(behaviors().slice(before)).toEqual(["instant"]);

  await act(async () => sources[0]!.emit({ type: "text", text: "new" }));
  expect(behaviors().at(-1)).toBe("smooth");
  expect(behaviors().filter((b) => b === "smooth")).toEqual(["smooth"]);
  await unmount();
});

test("a hidden log does not re-pin on resize", async () => {
  const { host, unmount } = await mount();
  const before = behaviors().length;
  await act(async () => observers.forEach((o) => o.cb([])));
  expect(behaviors().length).toBe(before);
  expect(host.querySelector(".chat-log")).toBeTruthy();
  await unmount();
});
