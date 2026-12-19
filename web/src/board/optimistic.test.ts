import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Task } from "../types";
import { apply, begin, positionBefore, reconcile, reset, SETTLE_TIMEOUT_MS } from "./optimistic";

const t = (id: string, status: Task["status"], position: number) => ({ id, status, position, auto_merge_effective: false } as Task);
const board = [t("a", "backlog", 1), t("b", "backlog", 2), t("c", "todo", 1)];

beforeEach(() => { vi.useFakeTimers(); reset(); });
afterEach(() => vi.useRealTimers());

test("apply renders the patch locally and reorders by position", () => {
  begin("b", { status: "todo", position: 0.5 });
  const shown = apply(board);
  expect(shown.map((x) => `${x.id}:${x.status}`)).toEqual(["b:todo", "a:backlog", "c:todo"]);
  expect(board[1]!.status).toBe("backlog");
});

test("rollback restores the snapshot", () => {
  const op = begin("a", { status: "todo" });
  expect(apply(board)[0]!.status).toBe("todo");
  op.rollback();
  expect(apply(board)).toBe(board);
});

test("a settled overlay survives a stale snapshot and retires on a matching one", () => {
  const op = begin("a", { status: "todo", position: 9 });
  op.settle();
  reconcile(board);
  expect(apply(board)[0]!.status).toBe("todo");
  const fresh = [t("a", "todo", 3), ...board.slice(1)];
  reconcile(fresh);
  expect(apply(fresh)).toBe(fresh);
});

test("an in-flight overlay is never retired by a snapshot", () => {
  begin("a", { status: "todo" });
  reconcile([t("a", "todo", 1)]);
  expect(apply(board)[0]!.status).toBe("todo");
});

test("a settled overlay expires without confirmation", () => {
  begin("a", { auto_merge_effective: true }).settle();
  vi.advanceTimersByTime(SETTLE_TIMEOUT_MS);
  expect(apply(board)).toBe(board);
});

test("overlapping actions on one task keep the pending overlay until both finish", () => {
  const first = begin("a", { status: "todo" });
  const second = begin("a", { auto_merge_effective: true });
  first.settle();
  expect(apply(board)[0]).toMatchObject({ status: "todo", auto_merge_effective: true });
  second.rollback();
  expect(apply(board)).toBe(board);
});

test("positionBefore mirrors the server midpoint rule", () => {
  const column = [t("a", "todo", 1), t("b", "todo", 2), t("c", "todo", 3)];
  expect(positionBefore(column, "a", "c")).toBe(0.5);
  expect(positionBefore(column, "c", "a")).toBe(2.5);
  expect(positionBefore(column, null, "a")).toBe(4);
  expect(positionBefore(column, "b", "a")).toBe(1);
});
