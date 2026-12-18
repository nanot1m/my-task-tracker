// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Composer } from "../web/src/chat/Composer";
import { useBoardView } from "../web/src/board/hooks/useBoardView";
import { FollowUp } from "../web/src/board/TaskChat";
import { flushPersisted, PERSIST_DEBOUNCE_MS, readPersisted, removePersisted, writePersisted } from "../web/src/persist";

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => { flushPersisted(); vi.unstubAllGlobals(); vi.useRealTimers(); });

async function render(ui: React.ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(ui));
  return { host, rerender: (next: React.ReactElement) => act(async () => root.render(next)), unmount: () => act(() => root.unmount()) };
}

const type = (el: HTMLTextAreaElement | HTMLInputElement, value: string) => act(async () => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});

test("writes are debounced, flushed on beforeunload and readable before they land", () => {
  vi.useFakeTimers();
  writePersisted("k", { a: 1 });
  expect(localStorage.getItem("k")).toBeNull();
  expect(readPersisted("k", null)).toEqual({ a: 1 });
  vi.advanceTimersByTime(PERSIST_DEBOUNCE_MS);
  expect(JSON.parse(localStorage.getItem("k")!)).toEqual({ a: 1 });

  writePersisted("k", 2, "session");
  dispatchEvent(new Event("beforeunload"));
  expect(sessionStorage.getItem("k")).toBe("2");

  removePersisted("k", "session");
  expect(readPersisted("k", "gone", "session")).toBe("gone");
  flushPersisted();
  expect(sessionStorage.getItem("k")).toBeNull();
});

test("board filters and search text round-trip per project", async () => {
  let views: ReturnType<typeof useBoardView>[] = [];
  const last = () => views[views.length - 1]!;
  function Probe({ project }: { project: string }) { views.push(useBoardView(project)); return null; }
  const first = await render(<Probe project="p1" />);
  await act(async () => { last().setQuery("auth"); });
  await act(async () => { last().setStatusFilter("todo"); });
  await act(async () => { last().setCollapsed((c) => [...c, "done" as const]); });
  await first.rerender(<Probe project="p2" />);
  expect(last().query).toBe("");
  await first.unmount();
  flushPersisted();

  views = [];
  const second = await render(<Probe project="p1" />);
  expect(last()).toMatchObject({ query: "auth", statusFilter: "todo", collapsed: ["done"] });
  await act(async () => { last().resetView(); });
  expect(last().filtered).toBe(false);
  await second.unmount();
});

test("the planner composer keeps its draft across remounts and clears it once sent", async () => {
  const onSend = vi.fn(() => Promise.resolve());
  const project = { id: "p1", name: "Demo" };
  const first = await render(<Composer project={project} busy={false} saving={false} onSend={onSend} />);
  await type(first.host.querySelector("textarea")!, "plan the login flow");
  await first.unmount();
  flushPersisted();
  expect(JSON.parse(localStorage.getItem("tt.draft.chat:p1")!)).toBe("plan the login flow");

  const second = await render(<Composer project={project} busy={false} saving={false} onSend={onSend} />);
  const textarea = second.host.querySelector("textarea")!;
  expect(textarea.value).toBe("plan the login flow");
  await act(async () => second.host.querySelector("form")!.requestSubmit());
  expect(onSend).toHaveBeenCalledWith("plan the login flow", []);
  expect(textarea.value).toBe("");
  flushPersisted();
  expect(localStorage.getItem("tt.draft.chat:p1")).toBeNull();
  await second.unmount();
});

test("a task follow-up draft is keyed by task and cleared after a successful send", async () => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })));
  const first = await render(<FollowUp id="t1" live={false} />);
  await type(first.host.querySelector("textarea")!, "also add tests");
  await first.unmount();
  flushPersisted();

  const other = await render(<FollowUp id="t2" live={false} />);
  expect(other.host.querySelector("textarea")!.value).toBe("");
  await other.unmount();

  const second = await render(<FollowUp id="t1" live={false} />);
  expect(second.host.querySelector("textarea")!.value).toBe("also add tests");
  await act(async () => second.host.querySelector("form")!.requestSubmit());
  expect(second.host.querySelector("textarea")!.value).toBe("");
  flushPersisted();
  expect(localStorage.getItem("tt.draft.task:t1")).toBeNull();
  await second.unmount();
});
