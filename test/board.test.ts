import { expect, test } from "vitest";
import type { Task } from "../web/src/App";
import { filterTasks, groupTasks, pickupHint, readyToggle } from "../web/src/board";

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
});

test("groups preserve card order and include unassigned tasks", () => {
  expect(groupTasks(tasks, "project")).toEqual([["a", [tasks[0], tasks[2], tasks[3]]], ["b", [tasks[1]]]]);
  expect(groupTasks(tasks, "assignee")).toEqual([["", [tasks[0], tasks[3]]], ["agent:x", tasks.slice(1, 3)]]);
  expect(groupTasks(tasks, "")).toEqual([["", tasks]]);
});

test("ready toggle moves Backlog to Todo and Todo back, except human-held Todo", () => {
  expect(readyToggle({ status: "backlog", assignee: null })?.status).toBe("todo");
  expect(readyToggle({ status: "backlog", assignee: "human:tim" })?.status).toBe("todo");
  expect(readyToggle({ status: "todo", assignee: null })?.status).toBe("backlog");
  expect(readyToggle({ status: "todo", assignee: "agent:x" })?.status).toBe("backlog");
  expect(readyToggle({ status: "todo", assignee: "human:tim" })).toBeNull();
  expect(readyToggle({ status: "in_progress", assignee: null })).toBeNull();
});
