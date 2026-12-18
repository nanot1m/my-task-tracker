import type { Task } from "./App";

export function filterTasks(tasks: Task[], query: string, status: string, assignment: string) {
  const needle = query.trim().replace(/^#/, "").toLowerCase();
  return tasks.filter(t =>
    (!status || t.status === status) &&
    (!assignment || Boolean(t.assignee) === (assignment === "assigned")) &&
    (!needle || [t.id, t.title, t.description, t.assignee, t.last_update]
      .some(value => value?.toLowerCase().includes(needle))));
}

export function groupTasks(tasks: Task[], group: string) {
  const groups = new Map<string, Task[]>();
  for (const task of tasks) {
    const key = group === "project" ? task.project_id : group === "assignee" ? task.assignee : "";
    const items = groups.get(key ?? "") ?? [];
    items.push(task);
    groups.set(key ?? "", items);
  }
  return [...groups];
}

export function pickupHint(t: Pick<Task, "status" | "assignee" | "pickup">): { text: string; tone: "ready" | "waiting" | "human" } | null {
  if (t.status !== "todo") return null;
  if (t.assignee?.startsWith("human:")) return { text: `${t.assignee.slice("human:".length)} will do this · no automatic pickup`, tone: "human" };
  if (!t.pickup) return null;
  return { text: t.pickup, tone: t.pickup.startsWith("ready") ? "ready" : "waiting" };
}

export function nestTasks(items: Task[], all: Map<string, Task>) {
  const present = new Set(items.map(t => t.id));
  const children = new Map<string, Task[]>();
  const roots: Task[] = [];
  for (const task of items) {
    let top: string | null = null;
    for (let id = task.parent_id; id; id = all.get(id)?.parent_id ?? null) {
      if (present.has(id)) top = id;
    }
    if (!top) roots.push(task);
    else children.set(top, [...(children.get(top) ?? []), task]);
  }
  return { roots, children };
}

export function readyToggle(t: Pick<Task, "status" | "assignee">): { status: "todo" | "backlog"; label: string; title: string } | null {
  if (t.status === "backlog") {
    const human = t.assignee?.startsWith("human:");
    return { status: "todo", label: "Ready", title: `Move to Todo · ${human ? "no automatic pickup while a person is assigned" : "an agent picks it up automatically when a slot is free"} (M)` };
  }
  if (t.status !== "todo" || t.assignee?.startsWith("human:")) return null;
  return { status: "backlog", label: "Back to backlog", title: "Move to Backlog · cancels the pending automatic pickup (M)" };
}
