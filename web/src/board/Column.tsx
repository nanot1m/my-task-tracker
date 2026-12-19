import { Fragment, useRef } from "react";
import { ChevronDown } from "lucide-react";
import { task } from "../api/tasks";
import type { Project } from "../Sidebar";
import type { PickEvent, Status, Task } from "../types";
import { InfoTip, Tooltip, useTooltip } from "../ui";
import { markDone } from "./actions";
import { Card } from "./Card";
import { positionBefore } from "./optimistic";
import { groupTasks, nestTasks } from "./tasks";
import "../board.css";

export const DROPPABLE: Status[] = ["backlog", "todo", "in_progress", "in_review", "done"];
// Cards disable pointer events while a drag is over the column, so the slot comes from geometry rather than the event target.
const dropSlot = (column: HTMLElement, y: number): string | null => {
  for (const card of column.querySelectorAll<HTMLElement>("[data-task-id]")) {
    const rect = card.getBoundingClientRect();
    if (y < rect.top + rect.height / 2) return card.dataset.taskId!;
  }
  return null;
};
export const COLUMNS: { status: Status; title: string; hint?: string }[] = [
  { status: "backlog", title: "Backlog", hint: "Not ready yet. Nothing here starts on its own; drag a card to Todo when it is ready." },
  { status: "todo", title: "Todo", hint: "Ready for pickup. Unassigned cards start an agent automatically when a slot is free; cards taken by a person wait for them." },
  { status: "in_progress", title: "In progress" },
  { status: "in_review", title: "In review" },
  { status: "blocked", title: "Needs human" },
  { status: "done", title: "Done" },
];

export type DropTarget = { status: Status; before: string | null } | null;

export function ColumnHead({ col, folded, count, dropping, onToggle }: { col: typeof COLUMNS[number]; folded: boolean; count: number; dropping: boolean; onToggle: () => void }) {
  const action = (folded ? "Expand" : "Collapse") + " " + col.title;
  const { shown, handlers } = useTooltip();
  const button = useRef<HTMLButtonElement>(null);
  return (
    <h2>
      <button ref={button} className="column-toggle" aria-expanded={!folded} aria-label={`${action} (${count})`} onClick={onToggle} {...handlers}>
        <span className="col-title">{col.title}</span>
        <span className="count">{count || (dropping ? "Drop here" : "Empty")}</span>
      </button>
      {!folded && col.hint && <InfoTip id={`col-hint-${col.status}`} label={`About ${col.title}`} text={col.hint} />}
      <ChevronDown className="col-chevron" aria-hidden onClick={onToggle} {...handlers} />
      {shown && <Tooltip anchor={button}>{action}</Tooltip>}
    </h2>
  );
}

export function Column({ col, items, droppable, folded, group, byId, parents, active, projects, selectedId, picked, onPick, onExtend, openTask, dropTarget, setDropTarget, setDraggingCard, bulkMove, onToggle }: {
  col: typeof COLUMNS[number]; items: Task[]; droppable: boolean; folded: boolean; group: string; byId: Map<string, Project>; parents: Map<string, Task>;
  active: Project | undefined; projects: Project[]; selectedId: string | null; picked: Set<string>; onPick: (id: string, e: PickEvent) => void; onExtend: (id: string, direction: -1 | 1) => void;
  openTask: (id: string) => void; dropTarget: DropTarget; setDropTarget: (target: DropTarget) => void; setDraggingCard: (dragging: boolean) => void;
  bulkMove: (ids: string[], status: Status, before: string | null) => void; onToggle: () => void;
}) {
  const move = (id: string, before: string | null) => {
    const from = parents.get(id);
    if (!from) return;
    if (from.status === col.status) {
      const i = items.findIndex((t) => t.id === id);
      if (before === id || items[i + 1]?.id === before || (before === null && i === items.length - 1)) return;
      return task(id, "move", { before }, { position: positionBefore(items, before, id) });
    }
    if (col.status === "done") return markDone(from);
    task(id, "move", { status: col.status, before }, { status: col.status, position: positionBefore(items, before, id) });
  };
  const reorder = (id: string, direction: -1 | 1) => {
    const { roots, children } = nestTasks(items, parents);
    const siblings = roots.some((t) => t.id === id) ? roots : [...children.values()].find((list) => list.some((t) => t.id === id));
    if (!siblings) return;
    const i = siblings.findIndex((t) => t.id === id);
    const target = direction === -1 ? siblings[i - 1] : siblings[i + 2];
    if (direction === -1 && i <= 0) return;
    if (direction === 1 && i >= siblings.length - 1) return;
    move(id, target?.id ?? null);
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const before = dropTarget?.status === col.status ? dropTarget.before : null;
    setDraggingCard(false);
    setDropTarget(null);
    const ids = e.dataTransfer.types.includes("text/task-ids") ? JSON.parse(e.dataTransfer.getData("text/task-ids")) as string[] : null;
    if (ids && ids.length > 1) bulkMove(ids, col.status, before);
    else move(e.dataTransfer.getData("text/task-id"), before);
  };
  const onDragOver = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const before = dropSlot(e.currentTarget, e.clientY);
    if (dropTarget?.status !== col.status || dropTarget.before !== before) setDropTarget({ status: col.status, before });
  };
  const line = dropTarget?.status === col.status ? dropTarget.before : undefined;
  return (
    <section className={`column ${col.status} ${folded ? "folded" : ""} ${dropTarget?.status === col.status ? "drop" : ""}`}
      onDragOver={droppable ? onDragOver : undefined}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropTarget(null); }}
      onDrop={droppable ? onDrop : undefined}>
      <ColumnHead col={col} folded={folded} count={items.length} dropping={dropTarget?.status === col.status} onToggle={onToggle} />
      {!folded && <div className="cards" data-column={col.status}>
        {groupTasks(items, group).map(([key, members]) => (
          <Fragment key={key}>
            {group && <h3 className="task-group">
              {group === "project" ? byId.get(key)?.name ?? (key || "No project") : key || "Unassigned"} ({members.length})
            </h3>}
            {(() => { const { roots, children } = nestTasks(members, parents); return roots.map((t) => <Fragment key={t.id}>
              {line === t.id && <div className="drop-line" aria-hidden />}
              <Card task={t} parents={parents} nested={children.get(t.id)} selectedId={selectedId} project={!active && projects.length > 1 && t.project_id ? byId.get(t.project_id) : undefined} selected={t.id === selectedId} onSelect={openTask} onReorder={group ? undefined : reorder} line={line}
                picked={picked.has(t.id)} group={picked.has(t.id) ? [...picked] : undefined} onPick={onPick} onExtend={onExtend} />
            </Fragment>); })()}
          </Fragment>
        ))}
        {line === null && <div className="drop-line" aria-hidden />}
      </div>}
    </section>
  );
}
