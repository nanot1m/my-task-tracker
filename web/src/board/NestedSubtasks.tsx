import { Fragment, useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { AGENT_NAMES, AgentModelPicker, shortLabel } from "../AgentModelPicker";
import { childReason } from "../ChildProgress";
import { usePersistedState } from "../persist";
import type { Task } from "../types";
import { ErrorBanner } from "../ui";
import { Avatar } from "./CardMeta";
import { CardTitle } from "./CardTitle";
import { useLaunch } from "./hooks/useLaunch";
import { Chip, RunState } from "./StatusChips";
import { TaskChat } from "./TaskChat";

export function NestedChild({ t, selected, onSelect, onReorder }: { t: Task; selected: boolean; onSelect: (id: string) => void; onReorder?: (id: string, direction: -1 | 1) => void }) {
  const [showChat, setShowChat] = usePersistedState(`tt.nest-chat.${t.id}`, false, "session");
  const [dragging, setDragging] = useState(false);
  const { agent, model, models, pick, launching, error, setError, launch } = useLaunch(t);
  const el = useRef<HTMLLIElement>(null);
  useEffect(() => { if (selected) el.current?.scrollIntoView({ block: "nearest" }); }, [selected]);
  const s = t.session;
  const live = s !== null && s.status !== "exited";
  const needsAnswer = t.question !== null || (t.poll !== null && t.poll.status === "open");
  const cls = ["nested-child", t.status, selected && "selected", dragging && "dragging", needsAnswer && "needs-answer"].filter(Boolean).join(" ");
  const canRun = !live && !t.waiting && t.status !== "done" && t.status !== "cancelled";
  return (
    <li className={cls} ref={el} draggable tabIndex={0} data-task-id={t.id} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      onDragStart={(e) => { e.stopPropagation(); e.dataTransfer.setData("text/task-id", t.id); e.dataTransfer.effectAllowed = "move"; setDragging(true); }}
      onDragEnd={(e) => { e.stopPropagation(); setDragging(false); }}
      onKeyDown={(e) => {
        if (!onReorder || !e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
        e.preventDefault();
        e.stopPropagation();
        onReorder(t.id, e.key === "ArrowUp" ? -1 : 1);
        requestAnimationFrame(() => el.current?.focus());
      }}>
      <div className="nested-row">
        <button className="title" onClick={() => onSelect(t.id)} title="Open details"><CardTitle title={t.title} /></button>
        {live ? <RunState session={s} /> : <Chip className={`badge ${needsAnswer ? "warn" : ""}`}>{childReason(t)}</Chip>}
        <Avatar id={t.assignee} />
        {canRun && <>
          <button className="quiet" disabled={launching} title={`Run with ${AGENT_NAMES[agent]} · ${model || "default"}`} onClick={() => launch()}>{launching ? "Starting…" : "Run"}</button>
          <AgentModelPicker compact label={`${t.title} agent and model`} agent={agent} model={model} codexModels={models} disabled={launching} onChange={pick} />
        </>}
        {t.status !== "cancelled" && <button className="quiet" aria-pressed={showChat} onClick={() => setShowChat(v => !v)}>Chat</button>}
      </div>
      {canRun && <div className="nested-agent">{shortLabel(agent, model)}{!t.agent && t.agent_effective ? " · inherited" : ""}</div>}
      {error && <ErrorBanner onDismiss={() => setError(null)}>{error}</ErrorBanner>}
      {showChat && <TaskChat id={t.id} live={live} />}
    </li>
  );
}

export function NestedSubtasks({ parent, children, selectedId, onSelect, onReorder, line }: { parent: Task; children: Task[]; selectedId: string | null; onSelect: (id: string) => void; onReorder?: (id: string, direction: -1 | 1) => void; line?: string | null }) {
  const key = `tt.nest.${parent.id}`;
  const [stored, setStored] = useState(() => localStorage.getItem(key));
  const collapsed = stored === null ? children.length > 5 : stored === "1";
  const toggle = () => {
    const next = collapsed ? "0" : "1";
    localStorage.setItem(key, next);
    setStored(next);
  };
  const done = children.filter(c => c.status === "done").length;
  return (
    <div className="nested">
      <button className="quiet nested-toggle" aria-expanded={!collapsed} onClick={toggle}>
        <ChevronDown /> {children.length} subtask{children.length === 1 ? "" : "s"} here{done ? ` · ${done} done` : ""}
      </button>
      {!collapsed && <ul className="nested-list">
        {children.map(c => <Fragment key={c.id}>
          {line === c.id && <li className="drop-line" aria-hidden />}
          <NestedChild t={c} selected={c.id === selectedId} onSelect={onSelect} onReorder={onReorder} />
        </Fragment>)}
      </ul>}
    </div>
  );
}
