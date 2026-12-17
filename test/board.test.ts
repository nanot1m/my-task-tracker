import { expect, test } from "vitest";
import type { Task } from "../web/src/App";
import { filterTasks, groupTasks } from "../web/src/board";

const tasks = [
  { id: "ab12", title: "Fix board", status: "todo", assignee: null, project_id: "a" },
  { id: "cd34", title: "Test board", status: "todo", assignee: "agent:x", project_id: "b" },
  { id: "ef56", description: "Board", status: "done", assignee: "agent:x", project_id: "a" },
] as Task[];

test("search intersects with status and assignment", () => {
  expect(filterTasks(tasks, " BOARD ", "todo", "assigned")).toEqual([tasks[1]]);
  expect(filterTasks(tasks, "#AB12", "", "unassigned")).toEqual([tasks[0]]);
  expect(filterTasks(tasks, "board", "done", "")).toEqual([tasks[2]]);
  expect(filterTasks(tasks, "", "", "")).toEqual(tasks);
});

test("groups preserve card order and include unassigned tasks", () => {
  expect(groupTasks(tasks, "project")).toEqual([["a", [tasks[0], tasks[2]]], ["b", [tasks[1]]]]);
  expect(groupTasks(tasks, "assignee")).toEqual([["", [tasks[0]]], ["agent:x", tasks.slice(1)]]);
  expect(groupTasks(tasks, "")).toEqual([["", tasks]]);
});
