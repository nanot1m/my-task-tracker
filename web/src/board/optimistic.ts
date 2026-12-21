import { useSyncExternalStore } from "react";
import type { Task } from "../types";

export type Patch = Partial<Pick<Task, "status" | "position" | "assignee" | "auto_merge" | "auto_merge_effective" | "agent" | "model" | "agent_effective" | "model_effective">>;
interface Entry { patch: Patch; settled: boolean }

// A settled overlay that no snapshot has confirmed is dropped after this long so a lost SSE message cannot pin stale state.
export const SETTLE_TIMEOUT_MS = 5000;

let entries = new Map<string, Entry>();
let pending = new Map<string, number>();
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

const matches = (task: Task, patch: Patch) =>
  (Object.keys(patch) as (keyof Patch)[]).every((k) => k === "position" || task[k] === patch[k]);

const setPending = (id: string, delta: number) => {
  const next = new Map(pending);
  const n = (next.get(id) ?? 0) + delta;
  if (n > 0) next.set(id, n); else next.delete(id);
  pending = next;
};

export function begin(id: string, patch: Patch = {}) {
  const previous = entries.get(id);
  entries = new Map(entries).set(id, { patch: { ...previous?.patch, ...patch }, settled: false });
  setPending(id, 1);
  emit();
  let done = false;
  const finish = (keep: boolean) => {
    if (done) return;
    done = true;
    setPending(id, -1);
    const entry = entries.get(id);
    if (entry && (pending.get(id) ?? 0) === 0) {
      entries = new Map(entries);
      if (keep) {
        entries.set(id, { ...entry, settled: true });
        setTimeout(() => { if (entries.get(id)?.settled) { entries = new Map(entries); entries.delete(id); emit(); } }, SETTLE_TIMEOUT_MS);
      } else entries.delete(id);
    }
    emit();
  };
  return { settle: () => finish(true), rollback: () => finish(false) };
}

// A snapshot that already reflects a settled overlay retires it; an in-flight one keeps rendering locally.
export function reconcile(tasks: Task[]) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  let next: Map<string, Entry> | null = null;
  for (const [id, entry] of entries) {
    if (!entry.settled) continue;
    const task = byId.get(id);
    if (task && !matches(task, entry.patch)) continue;
    next ??= new Map(entries);
    next.delete(id);
  }
  if (next) { entries = next; emit(); }
}

export function apply(tasks: Task[], overlay = entries): Task[] {
  if (!overlay.size) return tasks;
  let reorder = false;
  const out = tasks.map((t) => {
    const entry = overlay.get(t.id);
    if (!entry) return t;
    if (entry.patch.position !== undefined) reorder = true;
    return { ...t, ...entry.patch };
  });
  return reorder ? out.map((t, i) => [t, i] as const).sort((a, b) => a[0].position - b[0].position || a[1] - b[1]).map(([t]) => t) : out;
}

export const useOverlay = () => useSyncExternalStore(subscribe, () => entries);
export const usePending = (id: string) => useSyncExternalStore(subscribe, () => (pending.get(id) ?? 0) > 0);

export const reset = () => { entries = new Map(); pending = new Map(); emit(); };

// Position between the drop target and its predecessor, matching the server's midpoint rule.
export function positionBefore(column: Pick<Task, "id" | "position">[], before: string | null, moving: string): number {
  const rest = column.filter((t) => t.id !== moving);
  const index = before === null ? rest.length : rest.findIndex((t) => t.id === before);
  const prev = rest[index - 1]?.position ?? 0;
  const next = rest[index]?.position;
  return next === undefined ? prev + 1 : (prev + next) / 2;
}
