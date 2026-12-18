import { useState } from "react";
import type { Status } from "../../types";

export function useBoardView() {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [assignment, setAssignment] = useState("");
  const [group, setGroup] = useState("");
  const [attention, setAttention] = useState(false);
  const [hideEmpty, setHideEmpty] = useState(false);
  const [collapsed, setCollapsed] = useState<Status[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const filtered = Boolean(query || statusFilter || assignment);
  function resetFilters() {
    setQuery("");
    setStatusFilter("");
    setAssignment("");
    setAttention(false);
  }
  const resetView = () => { resetFilters(); setGroup(""); setHideEmpty(false); setCollapsed([]); };
  return {
    query, setQuery, statusFilter, setStatusFilter, assignment, setAssignment, group, setGroup, attention, setAttention,
    hideEmpty, setHideEmpty, collapsed, setCollapsed, searchOpen, setSearchOpen, filtered, resetFilters, resetView,
  };
}

export type BoardView = ReturnType<typeof useBoardView>;
