import { type RefObject, useCallback, useState } from "react";
import { Check, Columns3 } from "lucide-react";
import { removeTask, task } from "../api/tasks";
import { readPersisted, writePersisted } from "../persist";
import type { Project } from "../Sidebar";
import type { Status, Task } from "../types";
import { EmptyState, SkeletonCard } from "../ui";
import { Column, COLUMNS, DROPPABLE, type DropTarget } from "./Column";
import type { BoardView } from "./hooks/useBoardView";
import type { Selection } from "./hooks/useSelection";
import { prNumber, unmergedPr } from "./pr";
import { bulkMovePlan, bulkStatusPlan, cancelCandidates, deleteCandidates } from "./selection";
import { BulkBar } from "./Toolbar";
import "../board.css";

interface BoardScroll { left: number; columns: Record<string, number> }

export function BoardSkeleton() {
  return (
    <main className="board" aria-busy>
      {COLUMNS.map((col, i) => (
        <section key={col.status} className={`column ${col.status}`}>
          <h2><span className="col-title">{col.title}</span></h2>
          <div className="cards">{Array.from({ length: [1, 2, 1, 1, 0, 2][i] }, (_, j) => <SkeletonCard key={j} />)}</div>
        </section>
      ))}
    </main>
  );
}

export function Board({ all, parents, tasks, projects, byId, active, filter, selectedId, openTask, closeDetail, view, selection, boardEl }: {
  all: Task[]; parents: Map<string, Task>; tasks: Task[]; projects: Project[]; byId: Map<string, Project>; active: Project | undefined; filter: string;
  selectedId: string | null; openTask: (id: string) => void; closeDetail: () => void; view: BoardView; selection: Selection; boardEl: RefObject<HTMLDivElement | null>;
}) {
  const { statusFilter, group, attention, hideEmpty, collapsed, setCollapsed, filtered } = view;
  const { picked, marquee, pick, extend, startMarquee, clear } = selection;
  const [draggingCard, setDraggingCard] = useState(false);
  const [dropTarget, setDropTarget] = useState<DropTarget>(null);
  const mountBoard = useCallback((node: HTMLDivElement | null) => {
    boardEl.current = node;
    if (!node) return;
    const key = `tt.board-scroll.${filter}`;
    const saved = readPersisted<BoardScroll>(key, { left: 0, columns: {} }, "session");
    node.scrollLeft = saved.left;
    for (const list of node.querySelectorAll<HTMLElement>("[data-column]")) list.scrollTop = saved.columns[list.dataset.column!] ?? 0;
    const save = () => {
      const columns: Record<string, number> = {};
      for (const list of node.querySelectorAll<HTMLElement>("[data-column]")) columns[list.dataset.column!] = list.scrollTop;
      writePersisted(key, { left: node.scrollLeft, columns } satisfies BoardScroll, "session");
    };
    // Scroll events do not bubble; the capturing listener sees the board and every column list.
    node.addEventListener("scroll", save, true);
    return () => {
      save();
      node.removeEventListener("scroll", save, true);
      boardEl.current = null;
    };
  }, [filter]);
  const pickedTasks = all.filter((t) => picked.has(t.id));
  const runSteps = async (steps: { id: string; action: string; body: object }[]) => { for (const s of steps) await task(s.id, s.action, s.body); };
  const bulkMove = (ids: string[], status: Status, before: string | null = null) => {
    const items = ids.map((id) => parents.get(id)).filter((t): t is Task => Boolean(t));
    const prs = status === "done" ? items.filter(unmergedPr) : [];
    if (prs.length && !confirm(`Finish ${prs.length === 1 ? "the task" : `${prs.length} tasks`} without merging ${prs.length === 1 ? `PR #${prNumber(unmergedPr(prs[0]!)!.url)}` : "their PRs"}? This leaves the PRs unchanged.`)) return;
    return runSteps(bulkMovePlan(items, status, before));
  };
  const bulkStatus = (items: Task[], status: Status) => runSteps(bulkStatusPlan(items, status));
  const bulkCancel = () => {
    const items = cancelCandidates(pickedTasks);
    if (!confirm(`Cancel ${items.length === 1 ? "this task" : `${items.length} tasks`}?`)) return;
    return bulkStatus(items, "cancelled");
  };
  const bulkDelete = async () => {
    const items = deleteCandidates(pickedTasks);
    const subtasks = all.filter((t) => t.parent_id && items.some((p) => p.id === t.parent_id)).length;
    const what = items.length === 1 ? `"${items[0]!.title}"` : `${items.length} tasks`;
    if (!confirm(`Delete ${what}${subtasks ? ` and ${subtasks} subtask${subtasks === 1 ? "" : "s"}` : ""}? History and session records are removed too. This cannot be undone.`)) return;
    for (const t of items) {
      const r = await removeTask(t.id);
      if (!r.ok) { alert(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `${r.status} ${r.statusText}`); break; }
      if (t.id === selectedId) closeDetail();
    }
    clear();
  };
  const columns = COLUMNS.flatMap((col) => {
    const items = tasks.filter((t) => t.status === col.status);
    const droppable = DROPPABLE.includes(col.status);
    const hidden = (hideEmpty && !items.length) || Boolean(statusFilter && statusFilter !== col.status);
    if (hidden && !(draggingCard && droppable)) return [];
    return [{ col, items, droppable, folded: hidden || collapsed.includes(col.status) }];
  });
  return <>
    {pickedTasks.length > 1 && <BulkBar tasks={pickedTasks} project={active ?? null} board={boardEl} onMove={(status) => bulkMove(pickedTasks.map(t => t.id), status)}
      onStatus={bulkStatus} onCancel={bulkCancel} onDelete={bulkDelete} onRun={runSteps} onClear={clear} />}
    {filtered && !tasks.length ? <EmptyState icon={<Columns3 />} title="No matching tasks" hint="Change your search or filters, or choose Reset view." /> : attention && !tasks.length ? <EmptyState icon={<Check />} title="No tasks need attention" hint="Turn off Needs attention to see all tasks." /> : tasks.length === 0 ? (
      <EmptyState icon={<Columns3 />} title={active ? `No tasks in ${active.name}` : projects.length === 0 ? "No projects yet" : "No tasks yet"}
        hint={projects.length === 0 ? "Add a project from the sidebar to start tracking work." : "Choose + New task or ask the planner in chat to break down a goal."} />
    ) : <div className="board" ref={mountBoard} onPointerDown={startMarquee}
      onDragStart={e => { if (e.dataTransfer.types.includes("text/task-id")) setDraggingCard(true); }}
      onDragEnd={() => { setDraggingCard(false); setDropTarget(null); }}>
    {marquee && <div className="marquee" aria-hidden style={{ left: marquee.left, top: marquee.top, width: marquee.right - marquee.left, height: marquee.bottom - marquee.top }} />}
    {columns.map(({ col, items, droppable, folded }) => (
      <Column key={col.status} col={col} items={items} droppable={droppable} folded={folded} group={group} byId={byId} parents={parents} active={active} projects={projects}
        selectedId={selectedId} picked={picked} onPick={pick} onExtend={extend} openTask={openTask} dropTarget={dropTarget} setDropTarget={setDropTarget} setDraggingCard={setDraggingCard} bulkMove={bulkMove}
        onToggle={() => setCollapsed(prev => prev.includes(col.status) ? prev.filter(status => status !== col.status) : [...prev, col.status])} />
    ))}
    </div>}
  </>;
}
