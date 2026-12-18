// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { backoffMs, openStream } from "../web/src/api/stream";

let sources: FakeSource[] = [];
class FakeSource {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) { sources.push(this); }
  close() { this.closed = true; }
  fail(final: boolean) { this.readyState = final ? 2 : 0; this.onerror?.(); }
}

beforeEach(() => { sources = []; vi.useFakeTimers(); vi.stubGlobal("EventSource", FakeSource); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

test("backoff doubles and caps", () => {
  expect([0, 1, 2, 3, 10].map(backoffMs)).toEqual([1000, 2000, 4000, 8000, 30000]);
});

test("a dropped connection is left to the browser; a closed one is reopened with growing delays", () => {
  const error = vi.fn();
  const message = vi.fn();
  const close = openStream("/api/stream", { message, error });
  expect(sources).toHaveLength(1);

  sources[0]!.fail(false);
  expect(error).toHaveBeenCalledTimes(1);
  expect(sources).toHaveLength(1);
  expect(sources[0]!.closed).toBe(false);

  sources[0]!.fail(true);
  expect(sources[0]!.closed).toBe(true);
  vi.advanceTimersByTime(999);
  expect(sources).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(sources).toHaveLength(2);

  sources[1]!.fail(true);
  vi.advanceTimersByTime(1999);
  expect(sources).toHaveLength(2);
  vi.advanceTimersByTime(1);
  expect(sources).toHaveLength(3);

  sources[2]!.onmessage!({ data: "[]" });
  expect(message).toHaveBeenCalledWith("[]");
  sources[2]!.fail(true);
  vi.advanceTimersByTime(1000);
  expect(sources).toHaveLength(4);

  close();
  expect(sources[3]!.closed).toBe(true);
  sources[3]!.fail(true);
  vi.advanceTimersByTime(60_000);
  expect(sources).toHaveLength(4);
});
