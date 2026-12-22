import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, CircleHelp, Hourglass, TriangleAlert, Wrench } from "lucide-react";
import { AGENT_NAMES } from "../AgentModelPicker";
import { outcome } from "../activity";
import { task } from "../api/tasks";
import { ChildProgress } from "../ChildProgress";
import type { Project } from "../Sidebar";
import type { PickEvent, Task } from "../types";
import { Tooltip, useTooltip } from "../ui";
import { TaskActions, CardMenu } from "./CardActions";
import { Avatar, CardMeta } from "./CardMeta";
import { CardTitle } from "./CardTitle";
import { Log } from "./Log";
import { NestedSubtasks } from "./NestedSubtasks";
import { conflictLabel, latestPr, prNumber } from "./pr";
import { AutoMergeToggle, Chip, PickupBadge, PrStatusChip, QueuedBadge, RunState } from "./StatusChips";
import { TaskChat, Question } from "./TaskChat";
import { WorkflowProgress } from "./WorkflowProgress";
import { pickupHint, readyToggle } from "./tasks";
import { GitHubIcon, issueNumber } from "./GitHubIcon";
import { JiraIcon } from "./JiraIcon";
import "../card.css";

export const INTERACTIVE = "button, a, input, select, textarea, [role=dialog], .nested-child, .log, .task-chat";

export function Card({ task: t, parents, project, selected, onSelect, onReorder, nested = [], selectedId = null, line, picked = false, group, onPick, onExtend }: { task: Task; parents: Map<string, Task>; project?: Project; selected: boolean; onSelect: (id: string) => void; onReorder?: (id: string, direction: -1 | 1) => void; nested?: Task[]; selectedId?: string | null; line?: string | null; picked?: boolean; group?: string[]; onPick?: (id: string, e: PickEvent) => void; onExtend?: (id: string, direction: -1 | 1) => void }) {
  const [showLog, setShowLog] = useState(false);
  const [showChat, setShowChat] = useState(false);
  const [dragging, setDragging] = useState(false);
  const el = useRef<HTMLDivElement>(null);
  const titleEl = useRef<HTMLButtonElement>(null);
  const titleTip = useTooltip();
  useEffect(() => { if (selected) el.current?.scrollIntoView({ block: "nearest" }); }, [selected]);
  const parent = t.parent_id ? parents.get(t.parent_id) : null;
  const s = t.session;
  const live = s !== null && s.status !== "exited";
  const prChip = latestPr(t);
  const chips = prChip ? t.artifacts.filter((a) => a !== prChip) : t.artifacts;
  const subtasks = [...parents.values()].filter((c) => c.parent_id === t.id);
  const needsAnswer = t.question !== null || (t.poll !== null && t.poll.status === "open");
  const cls = ["card", t.status, selected && "selected", picked && "picked", dragging && "dragging", needsAnswer && "needs-answer"].filter(Boolean).join(" ");
  return (
    <div className={cls} ref={el} draggable tabIndex={0} data-task-id={t.id} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Shift+ArrowUp Shift+ArrowDown" aria-selected={picked || undefined}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/task-id", t.id);
        if (picked && group && group.length > 1) e.dataTransfer.setData("text/task-ids", JSON.stringify(group));
        e.dataTransfer.effectAllowed = "move";
        setDragging(true);
      }}
      onDragEnd={() => setDragging(false)}
      onClick={(e) => {
        if (!onPick || (e.target as Element).closest(INTERACTIVE) || getSelection()?.toString()) return;
        onPick(t.id, e);
      }}
      onKeyDown={(e) => {
        if (onExtend && e.shiftKey && e.target === e.currentTarget && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
          e.preventDefault();
          onExtend(t.id, e.key === "ArrowUp" ? -1 : 1);
          return;
        }
        if (onReorder && e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
          e.preventDefault();
          onReorder(t.id, e.key === "ArrowUp" ? -1 : 1);
          requestAnimationFrame(() => el.current?.focus());
          return;
        }
        if (e.key === "Enter" && e.target === e.currentTarget) { e.preventDefault(); onSelect(t.id); return; }
        const toggle = e.target === e.currentTarget && e.key.toLowerCase() === "m" && !e.metaKey && !e.ctrlKey && !e.altKey && !live ? readyToggle(t) : null;
        if (toggle) { e.preventDefault(); task(t.id, "status", { status: toggle.status }, { status: toggle.status }); }
      }}>
      {(project || parent) && <div className="parent">{[project?.name, parent?.title].filter(Boolean).join(" › ")}</div>}
      <div className="card-head">
        {t.type === "issue" && t.source_url && <a className="task-type" href={t.source_url} target="_blank" rel="noreferrer" title={`GitHub issue ${t.source_id ?? ""}`.trim()} aria-label={`GitHub issue #${issueNumber(t.source_id) ?? ""}`}><GitHubIcon /></a>}
        {t.type === "jira" && t.source_url && <a className="task-type" href={t.source_url} target="_blank" rel="noreferrer" title={`Jira issue ${t.source_id ?? ""}`.trim()} aria-label={`Jira issue ${t.source_id ?? ""}`.trim()}><JiraIcon /></a>}
        <button ref={titleEl} className="title" onClick={(e) => { if (onPick && (e.shiftKey || e.metaKey || e.ctrlKey)) onPick(t.id, e); else onSelect(t.id); }} {...titleTip.handlers}><CardTitle title={t.title} /></button>
        {titleTip.shown && <Tooltip anchor={titleEl}>Open details</Tooltip>}
        <Avatar id={t.assignee} />
        <CardMenu t={t} log={showLog} toggleLog={() => setShowLog((v) => !v)} />
      </div>
      {(s || t.waiting || t.next_in_line || needsAnswer || pickupHint(t)) && (
        <div className="badges">
          {s && <span className={`agent-type ${s.agent}`}>{AGENT_NAMES[s.agent]}</span>}
          {live && <RunState session={s} />}
          {s && !live && s.exit_reason !== "completed" && s.exit_code !== 0 && <Chip className="session exited" title={`${outcome(s).text}\nexit code ${s.exit_code ?? "none"}`}>{outcome(s).text}</Chip>}
          {t.next_in_line ? <Chip className="session waiting" title="Waiting for a slot, next in line\nA chat message is queued; it takes the next slot that frees" icon={<Hourglass />}>Waiting for a slot, next in line</Chip>
            : <QueuedBadge t={t} all={parents} onOpen={onSelect} />}
          <PickupBadge t={t} />
          {needsAnswer && <Chip className="badge warn" icon={<CircleHelp />}>needs answer</Chip>}
        </div>
      )}
      <ChildProgress parent={t} tasks={subtasks} />
      {t.workflow_run && <WorkflowProgress taskId={t.id} run={t.workflow_run} compact />}
      {nested.length > 0 && <NestedSubtasks parent={t} children={nested} selectedId={selectedId} onSelect={onSelect} onReorder={onReorder} line={line} />}
      {prChip && (
        <div className="badges">
          <a href={prChip.url} target="_blank" rel="noreferrer" title={prChip.url}>
            #{prNumber(prChip.url)} <ArrowUpRight />
          </a>
          <PrStatusChip pr={prChip.pr} url={prChip.url} autoMerge={t.auto_merge_effective} />
          <AutoMergeToggle t={t} />
          {t.conflict_resolution === "resolving" ? <Chip className="badge review" icon={<Wrench />}>Resolving conflicts</Chip>
            : t.conflict_resolution === "manual" ? <Chip className="badge danger" title="Needs manual conflict resolution\nAutomatic conflict resolution gave up; use Resolve conflicts" icon={<TriangleAlert />}>needs manual conflict resolution</Chip>
            : conflictLabel(prChip.pr) && <Chip className="badge danger">{conflictLabel(prChip.pr)!}</Chip>}
        </div>
      )}
      {!prChip && ["backlog", "todo", "in_progress"].includes(t.status) && <div className="badges"><AutoMergeToggle t={t} /></div>}
      {t.last_update && t.status !== "blocked" && <div className="update">{t.last_update}</div>}
      <Question t={t} />
      <CardMeta t={t} chips={chips} showChat={showChat} toggleChat={() => setShowChat((v) => !v)} />
      {showLog && s && <Log id={s.id} live={live} />}
      {showChat && <TaskChat id={t.id} live={live} />}
      {t.status !== "cancelled" && <TaskActions t={t} all={parents} card pendingSubtasks={subtasks.filter((c) => c.status !== "done" && c.status !== "cancelled").length} />}
    </div>
  );
}
