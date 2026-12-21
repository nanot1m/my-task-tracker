import type { Task } from "../types";

export function filterTasks(tasks: Task[], query: string, status: string, assignment: string, type = "") {
  const needle = query.trim().replace(/^#/, "").toLowerCase();
  return tasks.filter(t =>
    (!status || t.status === status) &&
    (!type || (t.type ?? "task") === type) &&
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

export function pickupHint(t: Pick<Task, "status" | "assignee" | "pickup"> & Partial<Pick<Task, "blocked_by">>): { text: string; tone: "ready" | "waiting" | "human" } | null {
  if (t.status === "backlog" && t.blocked_by?.length) return { text: `waiting on ${t.blocked_by.map((id) => "#" + id).join(", ")}`, tone: "waiting" };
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

// Mirrors the store's cascade: a parent moving between Backlog and Todo takes along subtasks in the same column not held by a person.
export function movingWith(t: Pick<Task, "id" | "status">, all: Map<string, Task>): Task[] {
  if (t.status !== "backlog" && t.status !== "todo") return [];
  return [...all.values()].filter((c) => c.parent_id === t.id && c.status === t.status && !c.assignee?.startsWith("human:"))
    .flatMap((c) => [c, ...movingWith(c, all)]);
}

export function readyToggle(t: Pick<Task, "status" | "assignee">, moving: Pick<Task, "id" | "title">[] = []): { status: "todo" | "backlog"; label: string; title: string } | null {
  const n = moving.length;
  const also = n ? `\nAlso moves ${moving.map((c) => `#${c.id} ${c.title}`).join(", ")}` : "";
  if (t.status === "backlog") {
    const human = t.assignee?.startsWith("human:");
    const label = n ? `Ready (+${n} subtask${n === 1 ? "" : "s"})` : "Ready";
    return { status: "todo", label, title: `Move to Todo · ${human ? "no automatic pickup while a person is assigned" : "an agent picks it up automatically when a slot is free"} (M)${also}` };
  }
  if (t.status !== "todo" || t.assignee?.startsWith("human:")) return null;
  return { status: "backlog", label: n ? `Back to backlog (+${n})` : "Back to backlog", title: `Move to Backlog · cancels the pending automatic pickup (M)${also}` };
}

export function siblingsOf(t: Pick<Task, "id" | "parent_id" | "project_id">, all: Map<string, Task>) {
  return [...all.values()].filter((s) => s.id !== t.id && s.parent_id === t.parent_id && (t.parent_id || s.project_id === t.project_id));
}

// Dependencies first, ties in board order; a cycle falls back to board order for what is left.
export function orderChildren(children: Task[]): Task[] {
  const ids = new Set(children.map((c) => c.id));
  const placed = new Set<string>();
  const out: Task[] = [];
  let rest = children;
  while (rest.length) {
    const ready = rest.filter((c) => (c.depends_on ?? []).every((d) => !ids.has(d) || placed.has(d)));
    const batch = ready.length ? ready : rest;
    for (const c of batch) { placed.add(c.id); out.push(c); }
    rest = rest.filter((c) => !placed.has(c.id));
  }
  return out;
}
