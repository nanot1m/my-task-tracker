import { useCallback, useState, type SetStateAction } from "react";

export type Scope = "local" | "session";
export const PERSIST_DEBOUNCE_MS = 250;

const pending = new Map<string, { scope: Scope; value: unknown }>();
let timer = 0;

const storage = (scope: Scope) => (scope === "session" ? sessionStorage : localStorage);

export function readPersisted<T>(key: string, fallback: T, scope: Scope = "local"): T {
  const queued = pending.get(key);
  if (queued) return queued.value === undefined ? fallback : (queued.value as T);
  try {
    const raw = storage(scope).getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function writePersisted(key: string, value: unknown, scope: Scope = "local") {
  pending.set(key, { scope, value });
  if (!timer) timer = window.setTimeout(flushPersisted, PERSIST_DEBOUNCE_MS);
}

export const removePersisted = (key: string, scope: Scope = "local") => writePersisted(key, undefined, scope);

export function flushPersisted() {
  clearTimeout(timer);
  timer = 0;
  for (const [key, { scope, value }] of pending) {
    try {
      if (value === undefined) storage(scope).removeItem(key);
      else storage(scope).setItem(key, JSON.stringify(value));
    } catch { /* quota or private mode */ }
  }
  pending.clear();
}

if (typeof window !== "undefined") {
  addEventListener("beforeunload", flushPersisted);
  addEventListener("pagehide", flushPersisted);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushPersisted(); });
}

export function usePersistedState<T>(key: string, initial: T, scope: Scope = "local") {
  const [state, setState] = useState(() => ({ key, value: readPersisted(key, initial, scope) }));
  const value = state.key === key ? state.value : readPersisted(key, initial, scope);
  const set = useCallback((next: SetStateAction<T>) => setState((prev) => {
    const current = prev.key === key ? prev.value : readPersisted(key, initial, scope);
    const value = typeof next === "function" ? (next as (p: T) => T)(current) : next;
    writePersisted(key, value, scope);
    return { key, value };
  }), [key, scope]);
  const clear = useCallback(() => {
    removePersisted(key, scope);
    setState({ key, value: initial });
  }, [key, scope]);
  return [value, set, clear] as const;
}

export const useDraft = (id: string) => usePersistedState(`tt.draft.${id}`, "");
