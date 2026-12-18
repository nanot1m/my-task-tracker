// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const history = [
  { type: "user", text: "hello" },
  { type: "text", text: "hi there" },
];
let messages: unknown[] = history;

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
  messages = history;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", FakeSource);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("fetch", vi.fn((url: string) => {
    if (url.endsWith("/planner")) return json({ agent: "claude", model: "", busy: false });
    if (url.endsWith("/queue")) return json([]);
    if (url.endsWith("/codex-models")) return json([]);
    return json(messages);
  }));
  HTMLElement.prototype.scrollTo = vi.fn();
});
afterEach(() => vi.unstubAllGlobals());

const behaviors = () => (HTMLElement.prototype.scrollTo as ReturnType<typeof vi.fn>).mock.calls.map(([o]) => (o as ScrollToOptions).behavior);

async function mount(hidden = false) {
  const { ChatPanel } = await import("../web/src/chat/ChatPanel");
  const host = document.createElement("div");
  host.hidden = hidden;
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<ChatPanel project={{ id: "p1", name: "Demo" }} />));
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

// jsdom has no layout: rows are 56px tall, the log is 400px once revealed, and scrollTo moves scrollTop.
function layOut(log: HTMLElement) {
  const height = (el: Element) => (el.classList.contains("pad") ? parseFloat((el as HTMLElement).style.height) : el.classList.contains("msg") ? 56 : 0);
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get() { return height(this); } });
  let scrollTop = 0;
  Object.defineProperty(log, "scrollTop", { configurable: true, get: () => scrollTop, set: (v: number) => { scrollTop = v; } });
  Object.defineProperty(log, "scrollHeight", { configurable: true, get: () => [...log.children].reduce((s, c) => s + height(c), 0) });
  log.scrollTo = (opts?: ScrollToOptions | number) => { scrollTop = Math.max(0, Math.min((opts as ScrollToOptions).top!, log.scrollHeight - log.clientHeight)); };
}

test("a chat mounted hidden shows its latest messages once revealed", async () => {
  messages = Array.from({ length: 50 }, (_, i) => ({ type: i % 2 ? "text" : "user", text: `m${i}` }));
  const { host, unmount } = await mount(true);
  const log = host.querySelector(".chat-log") as HTMLElement;
  layOut(log);
  expect(host.querySelectorAll(".msg").length).toBeGreaterThan(0);

  host.hidden = false;
  Object.defineProperty(log, "clientHeight", { value: 400, configurable: true });
  await act(async () => observers.forEach((o) => o.cb([])));
  await act(async () => observers.forEach((o) => o.cb([])));

  const shown = [...host.querySelectorAll(".msg")].map((m) => m.textContent);
  expect(shown.length).toBeGreaterThan(0);
  expect(shown.length).toBeLessThan(50);
  expect(shown.at(-1)).toContain("m49");
  expect(log.scrollHeight - log.clientHeight - log.scrollTop).toBeLessThanOrEqual(1);
  delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
  await unmount();
});

test("consecutive planner tool events render as one collapsible row with a labelled entry for empty events", async () => {
  messages = [{ type: "user", text: "go" }, { type: "tool", name: "create_task", input: { title: "T" } }, { type: "tool", name: "", input: {} }];
  const { host, unmount } = await mount();
  expect(host.querySelectorAll(".msg.tool").length).toBe(1);
  await act(async () => host.querySelector<HTMLButtonElement>(".tool-summary")!.click());
  expect([...host.querySelectorAll(".tool-calls li .tool-name")].map((n) => n.textContent)).toEqual(["create_task", "tool"]);
  await unmount();
});

test("a saved scroll position is restored instead of jumping to the bottom, and following state is saved", async () => {
  const { flushPersisted } = await import("../web/src/persist");
  sessionStorage.setItem("tt.chat-scroll./api/projects/p1/chat", JSON.stringify({ bottom: false, top: 120 }));
  const { host, unmount } = await mount();
  const log = host.querySelector(".chat-log") as HTMLElement;
  Object.defineProperty(log, "clientHeight", { value: 400, configurable: true });
  await act(async () => observers.forEach((o) => o.cb([])));
  const tops = (HTMLElement.prototype.scrollTo as ReturnType<typeof vi.fn>).mock.calls.map(([o]) => (o as ScrollToOptions).top);
  expect(tops).toContain(120);
  expect(behaviors().every((b) => b === "instant")).toBe(true);

  Object.defineProperty(log, "scrollHeight", { value: 400, configurable: true });
  Object.defineProperty(log, "scrollTop", { value: 0, configurable: true });
  await act(async () => log.dispatchEvent(new Event("scroll")));
  flushPersisted();
  expect(JSON.parse(sessionStorage.getItem("tt.chat-scroll./api/projects/p1/chat")!)).toEqual({ bottom: true });
  sessionStorage.clear();
  await unmount();
});
