import { expect, test } from "vitest";
import type { Task } from "../web/src/App";
import { backlogCandidates, boxFrom, bulkMovePlan, bulkStatusPlan, cancelCandidates, deleteCandidates, extendByArrow, marqueeSelect, rangeSelect, readyCandidates, runCandidates, takeCandidates, toggleOne } from "../web/src/selection";

const rect = (top: number, left = 0) => ({ left, top, right: left + 100, bottom: top + 50 });
const cards = ["a", "b", "c"].map((id, i) => ({ id, rect: rect(i * 100) }));

test("marquee selects intersecting cards and keeps a base selection", () => {
  const box = boxFrom({ x: 50, y: 40 }, { x: 60, y: 120 });
  expect([...marqueeSelect(cards, box)]).toEqual(["a", "b"]);
  expect([...marqueeSelect(cards, box, ["c"])]).toEqual(["c", "a", "b"]);
  expect([...marqueeSelect(cards, boxFrom({ x: 500, y: 0 }, { x: 600, y: 10 }))]).toEqual([]);
  expect([...marqueeSelect(cards, boxFrom({ x: 0, y: 50 }, { x: 10, y: 100 }))]).toEqual([]);
});

test("toggle, range and arrow extension stay within the column order", () => {
  expect([...toggleOne(["a"], "b")]).toEqual(["a", "b"]);
  expect([...toggleOne(["a", "b"], "a")]).toEqual(["b"]);
  const order = ["a", "b", "c", "d"];
  expect([...rangeSelect(order, "d", "b")]).toEqual(["b", "c", "d"]);
  expect([...rangeSelect(order, null, "b")]).toEqual(["b"]);
  expect([...rangeSelect(order, "x", "b", ["a"])]).toEqual(["a", "b"]);
  expect(extendByArrow(order, null, "b", 1)).toEqual({ selection: new Set(["b", "c"]), focus: "c" });
  expect(extendByArrow(order, "a", "b", 1)).toEqual({ selection: new Set(["a", "b", "c"]), focus: "c" });
  expect(extendByArrow(order, "c", "b", -1)).toEqual({ selection: new Set(["a", "b", "c"]), focus: "a" });
  expect(extendByArrow(order, null, "a", -1)).toBeNull();
  expect(extendByArrow(order, null, "zz", 1)).toBeNull();
});

test("bulk plans skip tasks already in place and route Done through the status endpoint", () => {
  const tasks = [
    { id: "a", status: "todo", assignee: null, session: null },
    { id: "b", status: "backlog", assignee: null, session: null },
    { id: "c", status: "in_review", assignee: "human:tim", session: null },
    { id: "d", status: "done", assignee: "agent:x", session: { status: "exited" } },
    { id: "e", status: "todo", assignee: "human:tim", session: { status: "running" } },
  ] as Task[];
  expect(bulkMovePlan(tasks, "todo", "x")).toEqual([
    { id: "b", action: "move", body: { status: "todo", before: "x" } },
    { id: "c", action: "move", body: { status: "todo", before: "x" } },
    { id: "d", action: "move", body: { status: "todo", before: "x" } },
  ]);
  expect(bulkMovePlan(tasks, "done")).toEqual(["a", "b", "c", "e"].map(id => ({ id, action: "status", body: { status: "done" } })));
  expect(bulkStatusPlan(tasks, "cancelled").map(s => s.id)).toEqual(["a", "b", "c", "d", "e"]);
  expect(readyCandidates(tasks).map(t => t.id)).toEqual(["b"]);
  expect(backlogCandidates(tasks).map(t => t.id)).toEqual(["a"]);
  expect(takeCandidates(tasks).map(t => t.id)).toEqual(["a", "b"]);
  expect(cancelCandidates(tasks).map(t => t.id)).toEqual(["a", "b", "c", "e"]);
  expect(runCandidates(tasks).map(t => t.id)).toEqual(["a", "b", "c"]);
  expect(deleteCandidates(tasks).map(t => t.id)).toEqual(["a", "b", "c", "d"]);
  expect(deleteCandidates([{ id: "p" }, { id: "k", parent_id: "p" }, { id: "o", parent_id: "x" }] as Task[]).map(t => t.id)).toEqual(["p", "o"]);
});
