import { expect, test } from "vitest";
import type { Task } from "../types";
import { filterTasks, groupTasks, nestTasks, orderChildren, pickupHint, readyToggle, siblingsOf } from "./tasks";

const tasks = [
  { id: "ab12", title: "Fix board", status: "todo", assignee: null, project_id: "a" },
  { id: "cd34", title: "Test board", status: "todo", assignee: "agent:x", project_id: "b" },
  { id: "ef56", description: "Board", status: "done", assignee: "agent:x", project_id: "a" },
  { id: "gh78", title: "Later board idea", status: "backlog", assignee: null, project_id: "a" },
] as Task[];

test("search intersects with status and assignment", () => {
  expect(filterTasks(tasks, " BOARD ", "todo", "assigned")).toEqual([tasks[1]]);
  expect(filterTasks(tasks, "#AB12", "", "unassigned")).toEqual([tasks[0]]);
  expect(filterTasks(tasks, "board", "done", "")).toEqual([tasks[2]]);
  expect(filterTasks(tasks, "", "", "")).toEqual(tasks);
  expect(filterTasks(tasks, "", "backlog", "")).toEqual([tasks[3]]);
});

test("pickup hints cover queued, held and non-Todo cards", () => {
  expect(pickupHint({ status: "todo", assignee: null, pickup: "ready for automatic pickup" })).toEqual({ text: "ready for automatic pickup", tone: "ready" });
  expect(pickupHint({ status: "todo", assignee: null, pickup: "waiting for slot" })).toEqual({ text: "waiting for slot", tone: "waiting" });
  expect(pickupHint({ status: "todo", assignee: null, pickup: "waiting on #ab12" })?.tone).toBe("waiting");
  expect(pickupHint({ status: "todo", assignee: "human:tim", pickup: null })).toEqual({ text: "tim will do this · no automatic pickup", tone: "human" });
  expect(pickupHint({ status: "todo", assignee: "agent:x", pickup: null })).toBeNull();
  expect(pickupHint({ status: "backlog", assignee: null, pickup: null })).toBeNull();
  expect(pickupHint({ status: "backlog", assignee: null, pickup: null, blocked_by: ["ab12", "cd34"] })).toEqual({ text: "waiting on #ab12, #cd34", tone: "waiting" });
});

test("children are ordered by dependencies and siblings share a parent or, for roots, a project", () => {
  const all = [
    { id: "p", parent_id: null, project_id: "a" },
    { id: "q", parent_id: null, project_id: "a" },
    { id: "r", parent_id: null, project_id: "b" },
    { id: "c1", parent_id: "p", depends_on: ["c2"] },
    { id: "c2", parent_id: "p", depends_on: [] },
    { id: "c3", parent_id: "p", depends_on: ["c1", "zz"] },
    { id: "x", parent_id: "q" },
  ] as Task[];
  const byId = new Map(all.map(t => [t.id, t]));
  expect(orderChildren(all.filter(t => t.parent_id === "p")).map(t => t.id)).toEqual(["c2", "c1", "c3"]);
  expect(orderChildren([{ id: "a", depends_on: ["b"] }, { id: "b", depends_on: ["a"] }] as Task[]).map(t => t.id)).toEqual(["a", "b"]);
  expect(siblingsOf(byId.get("c1")!, byId).map(t => t.id)).toEqual(["c2", "c3"]);
  expect(siblingsOf(byId.get("p")!, byId).map(t => t.id)).toEqual(["q"]);
  expect(siblingsOf(byId.get("x")!, byId)).toEqual([]);
});

test("groups preserve card order and include unassigned tasks", () => {
  expect(groupTasks(tasks, "project")).toEqual([["a", [tasks[0], tasks[2], tasks[3]]], ["b", [tasks[1]]]]);
  expect(groupTasks(tasks, "assignee")).toEqual([["", [tasks[0], tasks[3]]], ["agent:x", tasks.slice(1, 3)]]);
  expect(groupTasks(tasks, "")).toEqual([["", tasks]]);
});

test("nesting folds same-column descendants under the top-most present ancestor", () => {
  const all = [
    { id: "p", parent_id: null, status: "todo" },
    { id: "c1", parent_id: "p", status: "todo" },
    { id: "c2", parent_id: "p", status: "done" },
    { id: "g", parent_id: "c1", status: "todo" },
    { id: "o", parent_id: "missing", status: "todo" },
    { id: "lone", parent_id: "c2", status: "todo" },
  ] as Task[];
  const byId = new Map(all.map(t => [t.id, t]));
  const column = all.filter(t => t.status === "todo");
  const { roots, children } = nestTasks(column, byId);
  expect(roots.map(t => t.id)).toEqual(["p", "o"]);
  expect(children.get("p")?.map(t => t.id)).toEqual(["c1", "g", "lone"]);
  expect(nestTasks(all.filter(t => t.status === "done"), byId).roots.map(t => t.id)).toEqual(["c2"]);
});

test("ready toggle moves Backlog to Todo and Todo back, except human-held Todo", () => {
  expect(readyToggle({ status: "backlog", assignee: null })?.status).toBe("todo");
  expect(readyToggle({ status: "backlog", assignee: "human:tim" })?.status).toBe("todo");
  expect(readyToggle({ status: "todo", assignee: null })?.status).toBe("backlog");
  expect(readyToggle({ status: "todo", assignee: "agent:x" })?.status).toBe("backlog");
  expect(readyToggle({ status: "todo", assignee: "human:tim" })).toBeNull();
  expect(readyToggle({ status: "in_progress", assignee: null })).toBeNull();
  const kids = [{ id: "c1", title: "One" }, { id: "c2", title: "Two" }];
  expect(readyToggle({ status: "backlog", assignee: null }, kids.slice(0, 1))?.label).toBe("Ready (+1 subtask)");
  expect(readyToggle({ status: "backlog", assignee: null }, kids)?.title).toContain("Also moves #c1 One, #c2 Two");
  expect(readyToggle({ status: "todo", assignee: null }, kids)?.label).toBe("Back to backlog (+2)");
});
