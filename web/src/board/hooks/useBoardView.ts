import { useState, type SetStateAction } from "react";
import { usePersistedState } from "../../persist";
import type { Status } from "../../types";

interface View {
  query: string;
  statusFilter: string;
  assignment: string;
  type: string;
  group: string;
  attention: boolean;
  hideEmpty: boolean;
  collapsed: Status[];
}
const DEFAULTS: View = { query: "", statusFilter: "", assignment: "", type: "", group: "", attention: false, hideEmpty: false, collapsed: [] };
const resolve = <T>(next: SetStateAction<T>, prev: T) => (typeof next === "function" ? (next as (p: T) => T)(prev) : next);

export function useBoardView(project = "") {
  const [views, setViews] = usePersistedState<Record<string, Partial<View>>>("tt.views", {});
  const [searchOpen, setSearchOpen] = useState(false);
  const view: View = { ...DEFAULTS, ...views[project] };
  const patch = (changes: Partial<View>) => setViews((all) => ({ ...all, [project]: { ...DEFAULTS, ...all[project], ...changes } }));
  const setter = <K extends keyof View>(field: K) => (next: SetStateAction<View[K]>) =>
    setViews((all) => ({ ...all, [project]: { ...DEFAULTS, ...all[project], [field]: resolve(next, { ...DEFAULTS, ...all[project] }[field]) } }));
  const { query, statusFilter, assignment, type, group, attention, hideEmpty, collapsed } = view;
  const filtered = Boolean(query || statusFilter || assignment || type);
  const resetFilters = () => patch({ query: "", statusFilter: "", assignment: "", type: "", attention: false });
  const resetView = () => patch(DEFAULTS);
  return {
    query, setQuery: setter("query"), statusFilter, setStatusFilter: setter("statusFilter"), assignment, setAssignment: setter("assignment"), type, setType: setter("type"),
    group, setGroup: setter("group"), attention, setAttention: setter("attention"), hideEmpty, setHideEmpty: setter("hideEmpty"),
    collapsed, setCollapsed: setter("collapsed"), searchOpen, setSearchOpen, filtered, resetFilters, resetView,
  };
}

export type BoardView = ReturnType<typeof useBoardView>;
