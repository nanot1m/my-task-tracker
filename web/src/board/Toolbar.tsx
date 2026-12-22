import { Fragment, type ReactNode, type Ref, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Ban, Brush, ChevronDown, ChevronsDownUp, ChevronsUpDown, Ellipsis, Filter, RotateCcw, Search, SlidersHorizontal, Trash2, TriangleAlert, UserPlus, X, Zap } from "lucide-react";
import { AgentModelPicker, AGENT_NAMES, shortLabel } from "../AgentModelPicker";
import type { useModels } from "../ModelPicker";
import { Popover, type Align } from "../popover";
import type { Project } from "../Sidebar";
import type { Status, Task } from "../types";
import { Tooltip, useTooltip } from "../ui";
import { COLUMNS, DROPPABLE } from "./Column";
import type { BoardData } from "./hooks/useBoardData";
import type { BoardView } from "./hooks/useBoardView";
import { useAgentModel } from "./hooks/useLaunch";
import { useProjectCleanup } from "./hooks/useProjectCleanup";
import { OpenInItems, useEditorChoice, useEditors } from "./OpenIn";
import { backlogCandidates, cancelCandidates, deleteCandidates, readyCandidates, runCandidates, takeCandidates } from "./selection";
import { TaskComposer, type ComposerHandle } from "./TaskComposer";
import { GitHubIcon } from "./GitHubIcon";
import { ImportIssuesDialog } from "./ImportIssuesDialog";
import { JiraIcon } from "./JiraIcon";
import { ImportJiraDialog } from "./ImportJiraDialog";
import "../board.css";

export function MenuButton({ label, icon, badge = 0, align = "end", className = "", children }: {
  label: string; icon: ReactNode; badge?: number; align?: Align; className?: string; children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <div className={`menu-button ${className}`}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget) && !panel.current?.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={(e) => {
        if (!open) return;
        if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !(e.target instanceof HTMLSelectElement)) {
          e.preventDefault();
          const items = Array.from(panel.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input, select") ?? []);
          const index = items.indexOf(document.activeElement as HTMLElement);
          const next = e.key === "ArrowDown" ? index + 1 : (index <= 0 ? items.length : index) - 1;
          items[next % items.length]?.focus();
        }
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}>
      <button ref={trigger} className={open || badge > 0 ? "on" : ""} aria-haspopup="true" aria-expanded={open} aria-label={badge ? `${label} (${badge} active)` : label}
        onClick={(e) => { e.currentTarget.focus(); setOpen(!open); }}>
        {icon}<span className="menu-label">{label}</span>{badge > 0 && <span className="badge accent">{badge}</span>}
      </button>
      {open && (
        <Popover anchor={trigger} align={align} className="card-options menu-panel" role="group" aria-label={label} ref={panel}
          onMouseDown={(e) => { if (!(e.target instanceof Element && e.target.closest("select"))) e.preventDefault(); }}>
          {children(close)}
        </Popover>
      )}
    </div>
  );
}

export function AttentionToggle({ count, on, onToggle }: { count: number; on: boolean; onToggle: () => void }) {
  const { shown, handlers } = useTooltip();
  const button = useRef<HTMLButtonElement>(null);
  const label = `Needs attention (${count})`;
  return <>
    <button ref={button} {...handlers} className={`icon-btn attention ${on ? "on" : count === 0 ? "quiet muted" : "quiet"}`} aria-pressed={on} aria-label={label} onClick={onToggle}>
      <TriangleAlert />{count > 0 && <span className="badge warn">{count}</span>}
    </button>
    {shown && <Tooltip anchor={button}>{label}</Tooltip>}
  </>;
}

const union = (rects: DOMRect[]) => {
  if (!rects.length) return null;
  const left = Math.min(...rects.map(r => r.left)), top = Math.min(...rects.map(r => r.top));
  const right = Math.max(...rects.map(r => r.right)), bottom = Math.max(...rects.map(r => r.bottom));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
};

const selectionBox = (board: HTMLElement | null) =>
  union([...(board?.querySelectorAll<HTMLElement>(".card.picked") ?? [])].map(el => el.getBoundingClientRect()));

type BulkItem = { key: string; bar: ReactNode; menu: ReactNode };

export function BulkBar({ tasks, project, board, onMove, onStatus, onCancel, onDelete, onRun, onClear }: {
  tasks: Task[]; project: Project | null; board: RefObject<HTMLDivElement | null>; onMove: (status: Status) => void; onStatus: (items: Task[], status: Status) => void;
  onCancel: () => void; onDelete: () => void; onRun: (steps: { id: string; action: string; body: object }[]) => void; onClear: () => void;
}) {
  const { agent, model, models, pick: pickModel } = useAgentModel(project?.id);
  const ready = readyCandidates(tasks), backlog = backlogCandidates(tasks), take = takeCandidates(tasks), run = runCandidates(tasks), cancel = cancelCandidates(tasks), remove = deleteCandidates(tasks);
  const n = (items: Task[]) => items.length < tasks.length ? ` (${items.length})` : "";
  const ids = tasks.map(t => t.id).join(",");
  const [layoutTick, setLayoutTick] = useState(0);
  useEffect(() => {
    const el = board.current;
    if (!el || typeof MutationObserver === "undefined") return;
    const mo = new MutationObserver(() => setLayoutTick(t => t + 1));
    mo.observe(el, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style"] });
    return () => mo.disconnect();
  }, [board]);
  const [collapsed, setCollapsed] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const runEl = useRef<HTMLButtonElement>(null);
  const runTip = useTooltip();
  const menu = useRef<HTMLDivElement>(null);
  const launch = () => onRun(run.map(t => ({ id: t.id, action: "launch", body: { agent, model: model || undefined } })));
  const moveSelect = (<select className="input" aria-label="Move selected to" value="" onChange={e => { if (e.target.value) onMove(e.target.value as Status); }}>
    <option value="">Move to…</option>
    {COLUMNS.filter(c => DROPPABLE.includes(c.status)).map(c => <option key={c.status} value={c.status}>{c.title}</option>)}
  </select>);
  const items: BulkItem[] = [
    { key: "move", bar: moveSelect, menu: <div className="row">{moveSelect}</div> },
    ...ready.length ? [{ key: "ready", bar: <button onClick={() => onStatus(ready, "todo")}><ArrowRight /> Ready{n(ready)}</button>,
      menu: <button onClick={() => onStatus(ready, "todo")}><span className="icon"><ArrowRight /></span><span className="label">Ready{n(ready)}</span></button> }] : [],
    ...backlog.length ? [{ key: "backlog", bar: <button onClick={() => onStatus(backlog, "backlog")}><ArrowLeft /> Back to backlog{n(backlog)}</button>,
      menu: <button onClick={() => onStatus(backlog, "backlog")}><span className="icon"><ArrowLeft /></span><span className="label">Back to backlog{n(backlog)}</span></button> }] : [],
    ...take.length ? [{ key: "take", bar: <button onClick={() => onRun(take.map(t => ({ id: t.id, action: "claim", body: {} })))}>Take{n(take)}</button>,
      menu: <button onClick={() => onRun(take.map(t => ({ id: t.id, action: "claim", body: {} })))}><span className="icon"><UserPlus /></span><span className="label">Take{n(take)}</span></button> }] : [],
    ...run.length ? [{ key: "run", bar: <span className="launch">
        <button ref={runEl} className="primary" onClick={launch} {...runTip.handlers}>Run{n(run)}</button>
        {runTip.shown && <Tooltip anchor={runEl}>Run with {AGENT_NAMES[agent]} · {model || "default"}</Tooltip>}
        <AgentModelPicker label="Agent and model for selection" agent={agent} model={model} codexModels={models} onChange={pickModel} />
      </span>,
      menu: <button onClick={launch}><span className="icon"><Zap /></span><span className="label">Run{n(run)}</span><span className="hint">{shortLabel(agent, model)}</span></button> }] : [],
  ];
  const shown = items.slice(0, Math.max(0, items.length - collapsed));
  const overflow = items.slice(shown.length);
  // Shrink one item at a time until the row fits the board; a resize or a new selection starts over from the full row.
  useEffect(() => { setCollapsed(0); }, [ids]);
  useEffect(() => {
    const reset = () => setCollapsed(0);
    window.addEventListener("resize", reset);
    return () => window.removeEventListener("resize", reset);
  }, []);
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const limit = (board.current?.getBoundingClientRect().width || window.innerWidth) - 16;
    if (el.scrollWidth > limit && collapsed < items.length) setCollapsed(collapsed + 1);
  });
  const closeMenu = () => { setMenuOpen(false); more.current?.focus(); };
  return (
    <Popover anchor={() => selectionBox(board.current)} align="center" side="top" bounds={board} deps={[ids, tasks, layoutTick]}
      className="bulk-bar" role="toolbar" aria-label="Selected tasks" ref={bar}>
      <span className="badge accent selection-count">{tasks.length} selected</span>
      {shown.map(i => <Fragment key={i.key}>{i.bar}</Fragment>)}
      <span className="bulk-more"
        onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget) && !menu.current?.contains(e.relatedTarget)) setMenuOpen(false); }}
        onKeyDown={e => { if (menuOpen && e.key === "Escape") { e.stopPropagation(); closeMenu(); } }}>
        <button ref={more} className="quiet" aria-label="More actions for selection" aria-haspopup="menu" aria-expanded={menuOpen}
          onClick={e => { e.currentTarget.focus(); setMenuOpen(!menuOpen); }}><Ellipsis /></button>
        {menuOpen && <Popover anchor={more} align="end" className="card-options bulk-menu" role="menu" ref={menu}
          onMouseDown={e => { if ((e.target as Element).tagName !== "SELECT") e.preventDefault(); }}
          onClick={e => { if ((e.target as Element).closest("button")) closeMenu(); }}>
          {overflow.length > 0 && <div className="group">{overflow.map(i => <Fragment key={i.key}>{i.menu}</Fragment>)}</div>}
          {(cancel.length > 0 || remove.length > 0) && <div className="group">
            {cancel.length > 0 && <button className="danger" onClick={onCancel}><span className="icon"><Ban /></span><span className="label">Cancel{n(cancel)}</span></button>}
            {remove.length > 0 && <button className="danger" onClick={onDelete}><span className="icon"><Trash2 /></span><span className="label">Delete{n(remove)}</span><span className="hint">with subtasks</span></button>}
          </div>}
          <div className="group"><button onClick={onClear}><span className="icon"><X /></span><span className="label">Clear selection</span><span className="hint">Esc</span></button></div>
        </Popover>}
      </span>
    </Popover>
  );
}

export function Toolbar({ composer, search, active, data, models, view, flagged, focusSearch, openTask }: {
  composer: Ref<ComposerHandle>; search: RefObject<HTMLInputElement | null>; active: Project | undefined; data: BoardData;
  models: ReturnType<typeof useModels>; view: BoardView; flagged: number; focusSearch: () => void; openTask: (id: string) => void;
}) {
  const { projects, limits, saveLimits, toggleAutoMerge, toggleAutoResolve, toggleReserveChatSlot, toggleAutoUpdateMain, setUpdateCommand, setCodexModel, setPath } = data;
  const { query, setQuery, statusFilter, setStatusFilter, assignment, setAssignment, type, setType, group, setGroup, attention, setAttention, hideEmpty, setHideEmpty, collapsed, setCollapsed, searchOpen, setSearchOpen, filtered, resetView } = view;
  const cleanup = useProjectCleanup(active);
  const [importing, setImporting] = useState<"github" | "jira" | null>(null);
  const editors = useEditors();
  const [editor, setEditor] = useEditorChoice();
  return (
    <div className="toolbar">
      <div className="toolbar-row">
        <div className="new-task-group">
          <TaskComposer key={`task-composer:${active?.id ?? "all"}`} ref={composer} active={active} projects={projects}
            models={models} limits={limits} saveLimits={saveLimits} toggleAutoMerge={toggleAutoMerge} toggleAutoResolve={toggleAutoResolve} toggleReserveChatSlot={toggleReserveChatSlot} toggleAutoUpdateMain={toggleAutoUpdateMain} setUpdateCommand={setUpdateCommand} setCodexModel={setCodexModel} setPath={setPath} />
          <MenuButton label="More ways to add tasks" icon={<ChevronDown />} align="start" className="primary-menu">
            {(close) => <div className="group">
              <button disabled={!active} title={active ? undefined : "Select a project first"} onClick={() => { close(); setImporting("github"); }}>
                <span className="icon"><GitHubIcon /></span><span className="label">Import from GitHub issues…</span>
              </button>
              <button disabled={!active} title={active ? undefined : "Select a project first"} onClick={() => { close(); setImporting("jira"); }}>
                <span className="icon"><JiraIcon /></span><span className="label">Import from Jira…</span>
              </button>
            </div>}
          </MenuButton>
        </div>
        <div className={`board-search ${searchOpen || query ? "open" : ""}`}>
          <button type="button" className="quiet icon-btn search-toggle" aria-label="Search tasks" title="Search tasks"
            onClick={focusSearch}><Search /></button>
          <Search className="search-icon" aria-hidden />
          <input id="board-search" ref={search} className="input" type="search" aria-label="Search tasks"
            placeholder="Search tasks…" value={query} onChange={e => setQuery(e.target.value)} onBlur={() => setSearchOpen(false)} />
        </div>
        <MenuButton label="Filter" icon={<Filter />} align="start" className="filter-menu" badge={[statusFilter, assignment, type, group].filter(Boolean).length}>
          {() => <>
            <label className="menu-field">Status
              <select className="input" aria-label="Filter by status" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
                <option value="">All statuses</option>
                {COLUMNS.map(c => <option key={c.status} value={c.status}>{c.title}</option>)}
              </select>
            </label>
            <label className="menu-field">Assignment
              <select className="input" aria-label="Filter by assignment" value={assignment} onChange={e => setAssignment(e.target.value)}>
                <option value="">Any assignment</option>
                <option value="assigned">Assigned</option>
                <option value="unassigned">Unassigned</option>
              </select>
            </label>
            <label className="menu-field">Type
              <select className="input" aria-label="Filter by type" value={type} onChange={e => setType(e.target.value)}>
                <option value="">All types</option>
                <option value="task">Tasks</option>
                <option value="issue">GitHub issues</option>
                <option value="jira">Jira issues</option>
              </select>
            </label>
            <label className="menu-field">Grouping
              <select className="input" aria-label="Group within columns" value={group} onChange={e => setGroup(e.target.value)}>
                <option value="">No grouping</option>
                <option value="project">Group by project</option>
                <option value="assignee">Group by assignee</option>
              </select>
            </label>
          </>}
        </MenuButton>
        <div className="toolbar-right">
          <AttentionToggle count={flagged} on={attention} onToggle={() => setAttention(!attention)} />
          <MenuButton label="View" icon={<SlidersHorizontal />} className="view-menu">
            {(close) => <>
              <div className="group">
                <label className="hide-empty">
                  <input type="checkbox" checked={hideEmpty} onChange={e => setHideEmpty(e.target.checked)} />
                  Hide empty columns
                </label>
              </div>
              <div className="group">
                {collapsed.length > 0
                  ? <button onClick={() => { setCollapsed([]); close(); }}><span className="icon"><ChevronsUpDown /></span><span className="label">Expand all</span></button>
                  : <button onClick={() => { setCollapsed(COLUMNS.map(c => c.status)); close(); }}><span className="icon"><ChevronsDownUp /></span><span className="label">Collapse all</span></button>}
                <button disabled={!(filtered || attention || group || hideEmpty || collapsed.length > 0)} onClick={() => {
                  resetView();
                  close();
                }}><span className="icon"><RotateCcw /></span><span className="label">Reset view</span></button>
              </div>
              {active && <div className="group"><OpenInItems path={active.path} missing={false} editors={editors} choice={editor} onChoose={setEditor}
                item={(text, icon, onClick, o = {}) => <button key={text} disabled={o.disabled} onClick={() => { close(); onClick(); }}><span className="icon">{icon}</span><span className="label">{text}</span><span className="hint">{o.hint ?? ""}</span></button>} /></div>}
              {active && <div className="group">
                <button onClick={() => { close(); cleanup.open(); }}><span className="icon"><Brush /></span><span className="label">Clean up</span><span className="hint">worktrees and branches</span></button>
              </div>}
            </>}
          </MenuButton>
        </div>
      </div>
      {cleanup.dialog}
      {active && <ImportIssuesDialog key={active.id} project={active} open={importing === "github"} onClose={() => setImporting(null)} onOpenTask={(id) => { setImporting(null); openTask(id); }} />}
      {active && <ImportJiraDialog key={`jira:${active.id}`} project={active} open={importing === "jira"} onClose={() => setImporting(null)} onOpenTask={(id) => { setImporting(null); openTask(id); }} />}
    </div>
  );
}
