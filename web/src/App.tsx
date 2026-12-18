import { ModelPicker, useModels } from "./ModelPicker";
import { AgentModelPicker, type Agent, AGENT_NAMES, shortLabel } from "./AgentModelPicker";
import { activity, needsAttention, outcome } from "./activity";
import { useDesktopBadge } from "./desktop";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { ArrowLeft, ArrowRight, ArrowUpRight, Ban, Bot, Brush, ChartColumn, Check, CheckCheck, ChevronsDownUp, ChevronsUpDown, CircleHelp, Clock, Columns3, Ellipsis, Eye, Filter, GitPullRequest, Hourglass, MessageCircle, MessagesSquare, PanelLeft, PanelRight, Pencil, ChevronDown, Plus, RotateCcw, ScrollText, Search, SlidersHorizontal, Square, ThumbsUp, Trash2, TriangleAlert, User, UserMinus, UserPlus, Wrench, X, Zap } from "lucide-react";
import { ChildProgress, childReason, waitingOn } from "./ChildProgress";
import { filterTasks, groupTasks, nestTasks, orderChildren, pickupHint, readyToggle, siblingsOf } from "./board";
import { backlogCandidates, boxFrom, bulkMovePlan, bulkStatusPlan, cancelCandidates, deleteCandidates, extendByArrow, marqueeSelect, rangeSelect, readyCandidates, runCandidates, takeCandidates, toggleOne } from "./selection";
import { Fragment, type HTMLAttributes, type ReactNode, type Ref, type RefObject, createContext, useContext, memo, Suspense, lazy, useSyncExternalStore, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { CommandPalette } from "./CommandPalette";
import { isTyping, shortcutFor, stepFocus, type Command } from "./keys";
import { Chat } from "./Chat";
import { Sidebar, type Project } from "./Sidebar";
import { GitPage } from "./GitPage";
const CanvasPage = lazy(() => import("./CanvasPage").then((m) => ({ default: m.CanvasPage })));
import { Divider, useLayout } from "./layout";
import { useWindow } from "./virtual";
import { TopBar, type PageKey } from "./shell";
import { ToolsBanner } from "./ToolsBanner";
import { EmptyState, ErrorBanner, InfoTip, SkeletonCard, SkeletonLines, Tooltip, useTooltip } from "./ui";
import { Popover, type Align } from "./popover";

type Status = "backlog" | "todo" | "in_progress" | "in_review" | "blocked" | "done" | "cancelled";
export interface Task {
  id: string;
  title: string;
  description: string;
  status: Status;
  project_id: string | null;
  parent_id: string | null;
  depth: number;
  created_by: string;
  assignee: string | null;
  last_update: string | null;
  position: number;
  auto_merge: boolean | null;
  auto_merge_effective: boolean;
  updated_at: string;
  artifacts: Artifact[];
  merge: { outcome: "merged" | "skipped" | "failed"; auto: boolean; reason: string | null; url: string } | null;
  question: string | null;
  poll: Poll | null;
  session: { started_at: string; ended_at: string | null; id: string; agent: Agent; model: string | null; status: "running" | "paused" | "exited"; exit_code: number | null; exit_reason: string | null; resolving: 0 | 1 } | null;
  waiting: boolean;
  next_in_line: boolean;
  slot: string | null;
  pickup: string | null;
  depends_on: string[];
  blocked_by: string[];
  conflict_resolution: "resolving" | "manual" | null;
}
interface PrStatus {
  state: "open" | "draft" | "merged" | "closed";
  checks: { state: "none" | "pending" | "passing" | "failing"; total: number; pending: number; failed: number };
  review: "none" | "approved" | "changes_requested" | "review_required";
  mergeability: "unknown" | "clean" | "conflicts" | "blocked";
  error: string | null;
  fetched_at: string;
}
interface Artifact { conflicts?: boolean; label: string | null; url: string; pr: PrStatus | null }
interface LogLine { kind: "text" | "tool" | "result" | "stderr"; text: string }
interface ConversationItem { kind?: string; role: "user" | "agent" | "tool" | "system" | "queued"; text: string; at: string; actor: string; poll?: Poll }
interface Poll {
  id: string;
  task_id: string;
  question: string;
  options: string[];
  multi: boolean;
  status: "open" | "closed";
  votes: { voter: string; option: number }[];
  result: string | null;
}
function RunState({ session }: { session: NonNullable<Task["session"]> }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - Date.parse(session.started_at)) / 1000));
  const minutes = Math.floor(seconds / 60);
  const elapsed = minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m ${seconds % 60}s`;
  return <span className={`session ${session.status}`} title={session.model ?? "default"}>
    {session.status === "running" ? "Running" : "Paused"} · {elapsed}
  </span>;
}

const prNumber = (url: string) => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)\b/i.exec(url)?.[1];

const PR_STATE: Record<PrStatus["state"], [string, string]> = { open: ["review", "Open"], draft: ["", "Draft"], merged: ["ok", "Merged"], closed: ["danger", "Closed"] };
const CHECKS: Record<PrStatus["checks"]["state"], string> = { none: "no checks", pending: "checks running", passing: "checks passing", failing: "checks failing" };
const REVIEW: Record<PrStatus["review"], string> = { none: "no review", approved: "approved", changes_requested: "changes requested", review_required: "review required" };
const MERGEABLE: Record<PrStatus["mergeability"], string> = { unknown: "mergeability unknown", clean: "no conflicts", conflicts: "merge conflicts", blocked: "blocked by branch protection" };
function conflictLabel(pr: PrStatus | null) {
  if (pr?.mergeability !== "conflicts" || (pr.state !== "open" && pr.state !== "draft")) return null;
  return pr.error ? "Last known conflict" : "Merge conflict";
}

// Card chips truncate with an ellipsis, so the full text must live in the title.
function Chip({ className, title, icon, action, children, ...rest }: { className: string; title?: string; icon?: ReactNode; action?: ReactNode; children: ReactNode } & Omit<HTMLAttributes<HTMLSpanElement>, "title" | "children">) {
  const text = typeof children === "string" ? children : undefined;
  return <span className={`chip ${className}`} title={title ?? text} {...rest}>{icon}<span className="chip-text">{children}</span>{action}</span>;
}

function PrStatusChip({ pr, url, autoMerge }: { pr: PrStatus | null; url: string; autoMerge?: boolean }) {
  const am = autoMerge === undefined ? null : `auto-merge ${autoMerge ? "on" : "off"}`;
  if (!pr) return <span className="badge pr-status" title={["Waiting for GitHub status", am, url].filter(Boolean).join("\n")}><GitPullRequest /> …{autoMerge && <Zap aria-label="Auto-merge on" />}</span>;
  const [cls, label] = PR_STATE[pr.state];
  const open = pr.state === "open" || pr.state === "draft";
  const c = pr.checks;
  const checks = c.state === "failing" ? `${c.failed} of ${c.total} ${CHECKS.failing}` : c.state === "pending" ? `${c.pending} of ${c.total} ${CHECKS.pending}` : c.state === "passing" ? `${c.total} ${CHECKS.passing}` : CHECKS.none;
  const parts = open ? [checks, REVIEW[pr.review], MERGEABLE[pr.mergeability]] : [];
  const tone = !open ? cls
    : c.state === "failing" || pr.mergeability === "conflicts" || pr.review === "changes_requested" ? "danger"
    : c.state === "pending" || pr.mergeability === "unknown" ? "review"
    : pr.mergeability === "blocked" || pr.review === "review_required" ? "warn"
    : c.state !== "none" || pr.review === "approved" ? "ok" : cls;
  const icons = open && (<>
    {c.state === "failing" ? <><X aria-label="Failed" />{c.failed}</> : c.state === "pending" ? <Clock /> : c.state === "passing" ? <Check /> : null}
    {pr.review === "approved" ? <ThumbsUp /> : pr.review === "changes_requested" ? <Pencil /> : pr.review === "review_required" ? <Eye /> : null}
    {pr.mergeability === "conflicts" ? <TriangleAlert /> : pr.mergeability === "blocked" ? <Ban /> : null}
  </>);
  const tip = [label, ...parts, open ? am : null, pr.error ? `last refresh failed: ${pr.error}` : null, `updated ${ago(pr.fetched_at)}`, url].filter(Boolean).join("\n");
  return <Chip className={`badge pr-status ${tone} ${pr.error ? "stale" : ""}`} role="img" aria-label={tip} title={tip} icon={<GitPullRequest />}>{label}{icons}{open && autoMerge && <Zap aria-label="Auto-merge on" />}</Chip>;
}

function AutoMergeToggle({ t }: { t: Task }) {
  const inherited = t.auto_merge === null;
  return (
    <label className="auto-merge" title={`Squash-merge this task's PR as soon as checks pass and there are no conflicts, without waiting for a review; only GitHub branch protection can hold it${inherited ? "\nCurrently following the project setting" : ""}`}>
      <input type="checkbox" checked={t.auto_merge_effective} onChange={(e) => task(t.id, "auto-merge", { enabled: e.target.checked })} /> Auto-merge
    </label>
  );
}

const DROPPABLE: Status[] = ["backlog", "todo", "in_progress", "in_review", "done"];
// Cards disable pointer events while a drag is over the column, so the slot comes from geometry rather than the event target.
const dropSlot = (column: HTMLElement, y: number): string | null => {
  for (const card of column.querySelectorAll<HTMLElement>("[data-task-id]")) {
    const rect = card.getBoundingClientRect();
    if (y < rect.top + rect.height / 2) return card.dataset.taskId!;
  }
  return null;
};
const COLUMNS: { status: Status; title: string; hint?: string }[] = [
  { status: "backlog", title: "Backlog", hint: "Not ready yet. Nothing here starts on its own; drag a card to Todo when it is ready." },
  { status: "todo", title: "Todo", hint: "Ready for pickup. Unassigned cards start an agent automatically when a slot is free; cards taken by a person wait for them." },
  { status: "in_progress", title: "In progress" },
  { status: "in_review", title: "In review" },
  { status: "blocked", title: "Needs human" },
  { status: "done", title: "Done" },
];

const request = async (path: string, body: object = {}): Promise<{ error: string | null; data: Record<string, unknown> }> => {
  try {
    const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (r.ok) return { error: null, data };
    return { error: typeof data.error === "string" ? data.error : `${r.status} ${r.statusText}`, data };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), data: {} };
  }
};
const post = (path: string, body: object = {}) => request(path, body).then((r) => r.error);

type Toast = { text: string; undo?: () => void };
let showToast: (toast: Toast) => void = () => {};

// A parent moved between Backlog and Todo takes its subtasks along; Undo puts each card back without cascading again.
const announceMove = (id: string, data: Record<string, unknown>) => {
  const moved = Array.isArray(data.moved) ? (data.moved as string[]) : [];
  if (!moved.length || (data.status !== "todo" && data.status !== "backlog")) return;
  const previous = data.status === "todo" ? "backlog" : "todo";
  showToast({
    text: `Moved parent and ${moved.length} subtask${moved.length === 1 ? "" : "s"}`,
    undo: () => { for (const target of [id, ...moved]) post(`/api/tasks/${target}/status`, { status: previous, cascade: false }); },
  });
};
const task = (id: string, action: string, body: object = {}) => request(`/api/tasks/${id}/${action}`, body).then(({ error, data }) => {
  if (error) alert(error);
  else if (action === "status" || action === "move") announceMove(id, data);
});

function Toasts({ toast, onClose }: { toast: Toast | null; onClose: () => void }) {
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(onClose, 6000);
    return () => clearTimeout(timer);
  }, [toast, onClose]);
  if (!toast) return null;
  return (
    <div className="toast" role="status">
      <span>{toast.text}</span>
      {toast.undo && <button className="quiet" onClick={() => { toast.undo!(); onClose(); }}>Undo</button>}
      <button className="quiet" aria-label="Dismiss" onClick={onClose}><X /></button>
    </div>
  );
}
const latestPr = (t: Task) => t.artifacts.findLast(a => prNumber(a.url));

const unmergedPr = (t: Task) => {
  const pr = t.status === "in_review" ? latestPr(t) : undefined;
  return pr && pr.pr?.state !== "merged" && (pr.pr?.state !== "closed" || pr.pr.error) ? pr : undefined;
};

function markDone(t: Task) {
  const pr = unmergedPr(t);
  if (pr && !confirm(`Finish the task without merging PR #${prNumber(pr.url)}? This leaves the PR unchanged. Cancel to keep the task in review.`)) return;
  return task(t.id, "status", { status: "done" });
}

const INTERACTIVE = "button, a, input, select, textarea, [role=dialog], .nested-child, .log, .task-chat";
export type PickEvent = Pick<React.MouseEvent, "shiftKey" | "metaKey" | "ctrlKey">;
// Card order within the column that holds `id`, so range and arrow selection never cross columns.
const columnOrder = (id: string) => {
  const card = document.querySelector(`[data-task-id="${CSS.escape(id)}"]`);
  return [...(card?.closest(".column")?.querySelectorAll<HTMLElement>("[data-task-id]") ?? [])].map(el => el.dataset.taskId!);
};

const session = (id: string, action: string) => post(`/api/sessions/${id}/${action}`).then((err) => { if (err) alert(err); });

async function deleteTask(t: Task) {
  if (!confirm(`Delete "${t.title}"? Its subtasks, history and session records are removed too. This cannot be undone.`)) return;
  const r = await fetch(`/api/tasks/${t.id}`, { method: "DELETE" });
  if (!r.ok) { alert(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `${r.status} ${r.statusText}`); return; }
  if (taskIdFromPath(location.pathname) === t.id) { history.pushState(null, "", "/"); dispatchEvent(new PopStateEvent("popstate")); }
}

const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};

const actorName = (id: string) => { const [kind, name] = id.split(":", 2); return kind === "agent" ? `Agent ${name ?? id}` : name ?? id; };

export const taskPath = (id: string) => "/tasks/" + id;
export const taskIdFromPath = (pathname: string) => /^\/tasks\/([^/]+)$/.exec(pathname)?.[1] ?? null;

function TaskLink({ id, onOpen, className, children }: { id: string; onOpen: (id: string) => void; className?: string; children: React.ReactNode }) {
  return <a href={taskPath(id)} className={className} onClick={(e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onOpen(id);
  }}>{children}</a>;
}

function Actor({ id }: { id: string | null }) {
  if (!id) return <span className="actor unassigned">unassigned</span>;
  const [kind, name] = id.split(":", 2);
  return <span className={`actor ${kind}`}>{kind === "agent" ? <Bot /> : <User />} {name ?? id}</span>;
}

function Avatar({ id }: { id: string | null }) {
  if (!id) return null;
  const [kind, name = id] = id.split(":", 2);
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  return <span className={`avatar ${kind}`} title={id} style={{ "--hue": hue } as React.CSSProperties}>{kind === "agent" ? <Bot /> : name.slice(0, 2).toUpperCase()}</span>;
}

export function useSessionLog(id: string, live: boolean) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    setLines([]);
    setStale(false);
    let next = 0;
    let stop = false;
    const tick = async () => {
      try {
        const r = await fetch(`/api/sessions/${id}/log?after=${next}`);
        if (!r.ok) throw new Error(r.statusText);
        const d = (await r.json()) as { lines: LogLine[]; next: number };
        if (stop) return;
        next = d.next;
        setStale(false);
        if (d.lines.length) setLines((l) => [...l, ...d.lines].slice(-200));
      } catch {
        if (!stop) setStale(true);
      }
    };
    tick();
    const h = setInterval(tick, live ? 2000 : 8000);
    return () => { stop = true; clearInterval(h); };
  }, [id, live]);
  return { lines, stale };
}

export function Log({ id, live }: { id: string; live: boolean }) {
  const { lines, stale } = useSessionLog(id, live);
  return (
    <pre className="log" aria-live={live ? "polite" : undefined}>
      {stale && <div className="stderr">log unavailable · retrying…</div>}
      {lines.length ? lines.map((l, i) => <div key={i} className={l.kind}>{l.text}</div>) : !stale && "no output yet"}
    </pre>
  );
}

function TaskChat({ id, live }: { id: string; live: boolean }) {
  const [items, setItems] = useState<ConversationItem[] | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      const r = await fetch(`/api/tasks/${id}/conversation`);
      if (r.ok && !stop) setItems(await r.json());
    };
    tick();
    const h = setInterval(tick, live ? 2000 : 5000);
    return () => { stop = true; clearInterval(h); };
  }, [id, live]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: "nearest" }); }, [items?.length]);
  return (
    <div className="task-chat">
      <div className="task-chat-log">
        {items === null ? <SkeletonLines n={3} />
          : items.length === 0 ? <EmptyState compact icon={<MessageCircle />} title="No activity yet" hint="A message here starts an agent on this task." />
          : items.map((it, i) => it.poll
            ? <div key={i} className="tc agent has-poll"><PollView poll={it.poll} /></div>
            : <div key={i} className={`tc ${it.role}`} title={it.at || undefined}>
                {it.role === "tool" && <Wrench />}
                {(it.role === "user" || it.role === "agent" || it.role === "queued") && <span className="who">{it.role === "queued" ? it.kind === "next_in_line" ? "Waiting for a slot, next in line" : "Queued" : actorName(it.actor)}{it.at && <span className="at"> · {ago(it.at)}</span>}</span>}
                {it.text}
              </div>)}
        <div ref={bottom} />
      </div>
      <FollowUp id={id} live={live} />
    </div>
  );
}

function SecondaryActions({ t, menu = false }: { t: Task; menu?: boolean }) {
  const item = (label: string, hint: string, icon: ReactNode) => menu ? <><span className="icon">{icon}</span><span className="label">{label}</span><span className="hint">{hint}</span></> : label;
  return <>
    {(t.status === "backlog" || t.status === "todo") && !t.assignee && <button className="quiet" onClick={() => task(t.id, "claim")}>{item("Take", "assign to me", <UserPlus />)}</button>}
    {(!t.session || t.session.status === "exited") && t.assignee && t.status !== "done" && t.status !== "cancelled" && <button className="quiet" onClick={() => task(t.id, "unassign")}>{item("Unassign", "clear assignee", <UserMinus />)}</button>}
    {t.status !== "done" && t.status !== "cancelled" && t.status !== "in_review" && <button className="quiet" onClick={() => task(t.id, "status", { status: "done" })}>{item("Mark done", "without merging PR", <CheckCheck />)}</button>}
    {t.status !== "done" && t.status !== "cancelled" && (
      <button className={menu ? "danger" : "quiet"} onClick={() => task(t.id, "status", { status: "cancelled" })}>{item("Cancel task", "", <Ban />)}</button>
    )}
  </>;
}

function CardMenu({ t, log, toggleLog }: { t: Task; log: boolean; toggleLog: () => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const live = t.session && t.session.status !== "exited";
  const groups: ReactNode[] = [];
  if (live && t.session!.status === "running") groups.push(<button key="pause" onClick={() => session(t.session!.id, "pause")}><span className="icon"><Hourglass /></span><span className="label">Pause agent</span></button>);
  if (live && t.session!.status === "paused") groups.push(<button key="resume" onClick={() => session(t.session!.id, "resume")}><span className="icon"><Zap /></span><span className="label">Resume agent</span></button>);
  if (live) groups.push(<button key="stop" className="danger" onClick={() => session(t.session!.id, "stop")}><span className="icon"><Square /></span><span className="label">Stop agent</span></button>);
  if (t.session) groups.push(<button key="log" onClick={toggleLog}><span className="icon"><ScrollText /></span><span className="label">{log ? "Hide log" : "Show log"}</span><span className="hint">agent output</span></button>);
  if (t.status === "done" || t.status === "cancelled") groups.push(<button key="reopen" onClick={() => task(t.id, "status", { status: "backlog" })}><span className="icon"><RotateCcw /></span><span className="label">Reopen</span><span className="hint">back to backlog</span></button>);
  return (
    <div className="card-menu"
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget) && !panel.current?.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={(e) => {
        if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
          e.preventDefault();
          const items = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          const next = e.key === "ArrowDown" ? index + 1 : (index <= 0 ? items.length : index) - 1;
          items[next % items.length]?.focus();
        }
        if (open && e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}>
      <button ref={trigger} className="quiet" title="More actions" aria-label={`More actions for ${t.title}`} aria-expanded={open}
        onClick={(e) => { e.currentTarget.focus(); setOpen(!open); }}><Ellipsis /></button>
      {open && (
        <Popover anchor={trigger} align="end" className="card-options" role="menu" ref={panel} onMouseDown={(e) => e.preventDefault()} onClick={close}>
          {groups.length > 0 && <div className="group">{groups}</div>}
          {t.status !== "done" && t.status !== "cancelled" && <div className="group"><SecondaryActions t={t} menu /></div>}
          {!live && <div className="group"><button className="danger" onClick={() => deleteTask(t)}><span className="icon"><Trash2 /></span><span className="label">Delete</span><span className="hint">with subtasks</span></button></div>}
        </Popover>
      )}
    </div>
  );
}

function ChatButton({ t, open, toggle }: { t: Task; open: boolean; toggle: () => void }) {
  const key = `tt.chatSeen.${t.id}`;
  const seen = useSyncExternalStore(subscribeAgent, () => localStorage.getItem(key));
  const pending = t.question !== null || (t.poll !== null && t.poll.status === "open");
  const unread = !open && (pending || (t.last_update !== null && seen !== t.last_update));
  useEffect(() => {
    if (!open || t.last_update === null || seen === t.last_update) return;
    localStorage.setItem(key, t.last_update);
    window.dispatchEvent(new Event("agent-change"));
  }, [open, key, seen, t.last_update]);
  const tip = pending ? "Chat · the agent is waiting for an answer" : unread ? "Chat · new activity" : open ? "Hide chat" : "Chat with the task agent";
  return (
    <button className={`quiet chat-toggle ${open ? "on" : ""}`} title={tip} aria-pressed={open} onClick={toggle}>
      <MessageCircle /> Chat{unread && <span className={`dot ${pending ? "pending" : ""}`} aria-label={pending ? "waiting for your answer" : "new activity"} />}
    </button>
  );
}

const CodexModels = createContext<string[]>([]);

function TaskActions({ t, card = false, subtasks = 0, pendingSubtasks = 0, onDeleted }: { t: Task; card?: boolean; subtasks?: number; pendingSubtasks?: number; onDeleted?: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);
  const [agent, pickAgent] = useProjectAgent(t.project_id);
  const models = useContext(CodexModels);
  const modelKey = `tt.model.${t.project_id ?? "global"}.${agent}`;
  const model = useSyncExternalStore(subscribeAgent, () => localStorage.getItem(modelKey) ?? "");
  const pick = (next: Agent, id: string) => {
    localStorage.setItem(`tt.model.${t.project_id ?? "global"}.${next}`, id);
    pickAgent(next);
  };
  const launch = async (action = "launch") => {
    setError(null);
    setLaunching(true);
    const err = await post(`/api/tasks/${t.id}/${action}`, { agent, model: model || undefined });
    setLaunching(false);
    if (err) setError(`Launch failed: ${err}`);
  };
  const pr = latestPr(t);
  const canMerge = pr && pr.pr?.state !== "closed" && pr.pr?.state !== "merged";
  const [merging, setMerging] = useState(false);
  const merge = async () => {
    if (!pr || !confirm(`Squash-merge ${pr.url.replace(/^https:\/\/github\.com\//, "")} and delete its branch?`)) return;
    setError(null);
    setMerging(true);
    const err = await post(`/api/tasks/${t.id}/merge`);
    setMerging(false);
    if (err) setError(`Merge failed: ${err}`);
  };
  const s = t.session;
  const live = s !== null && s.status !== "exited";
  const waitingOnChildren = pendingSubtasks > 0 && (t.status === "backlog" || t.status === "todo");
  const toggle = live || waitingOnChildren ? null : readyToggle(t);
  const reviewWithPr = t.status === "in_review" && Boolean(canMerge);
  const showRun = !live && !t.waiting && !waitingOnChildren && t.status !== "cancelled" && (t.status === "done" ? Boolean(pr?.conflicts) : !(card && reviewWithPr));
  const [deleting, setDeleting] = useState(false);
  const row: ReactNode[] = [];
  if (live && !card && s.status === "running") row.push(<button key="pause" onClick={() => session(s.id, "pause")}>Pause</button>);
  if (live && !card && s.status === "paused") row.push(<button key="resume" onClick={() => session(s.id, "resume")}>Resume</button>);
  if (live) row.push(<button key="stop" className="danger" onClick={() => session(s.id, "stop")}><Square /> Stop</button>);
  if (showRun) row.push(
    <div key="launch" className="launch">
      <button className="primary" title={`Run with ${AGENT_NAMES[agent]} · ${model || "default"}`} disabled={launching} onClick={() => launch(t.status === "done" ? "resolve" : "launch")}>
        {launching ? "Starting…" : t.status === "done" ? "Resolve conflicts" : "Run"}
      </button>
      <AgentModelPicker label="Agent and model" agent={agent} model={model} codexModels={models} disabled={launching} onChange={pick} />
    </div>);
  if (toggle) row.push(<button key="move" className="move" title={toggle.title} onClick={() => task(t.id, "status", { status: toggle.status })}>
    {toggle.status === "todo" ? <ArrowRight /> : <ArrowLeft />} {toggle.label}
  </button>);
  if (t.status === "in_review" && canMerge && pr.conflicts && !live && t.conflict_resolution !== "resolving") row.push(<button key="retry" disabled={launching || merging} title="Queue an automatic resolve attempt now, even though master has not moved since the last one" onClick={() => launch("retry-resolve")}>Retry resolve now</button>);
  if (t.status === "in_review" && canMerge) row.push(<button key="merge" className="primary" disabled={merging} onClick={merge}>{merging ? "Merging…" : "Merge PR"}</button>);
  if (t.status === "in_review") row.push(<button key="done" disabled={merging} title={pr && pr.pr?.state !== "merged" ? "Finishes the task without merging the PR" : undefined} onClick={() => markDone(t)}>Done</button>);
  if (canMerge && pr.conflicts && (live || t.status !== "done") && t.status !== "cancelled") row.push(<button key="resolve" disabled={live || launching || merging} onClick={() => launch("resolve")}>Resolve conflicts</button>);
  if (!card) {
    row.push(<SecondaryActions key="secondary" t={t} />);
    if (t.status === "done" || t.status === "cancelled") row.push(<button key="reopen" className="quiet" onClick={() => task(t.id, "status", { status: "backlog" })}>Reopen</button>);
    row.push(<button key="delete" className="quiet danger" disabled={live} title={live ? "Stop the running agent first" : "Permanently delete this task"} onClick={() => setDeleting(true)}>Delete</button>);
  }
  return (
    <>
      {error && <ErrorBanner onDismiss={() => setError(null)}>{error}</ErrorBanner>}
      {row.length > 0 && <div className="actions">{row}</div>}
      {deleting && <DeleteDialog t={t} subtasks={subtasks} onClose={() => setDeleting(false)} onDeleted={() => { setDeleting(false); onDeleted?.(); }} />}
    </>
  );
}

function DeleteDialog({ t, subtasks, onClose, onDeleted }: { t: Task; subtasks: number; onClose: () => void; onDeleted: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/tasks/${t.id}`, { method: "DELETE" });
      if (r.ok) return onDeleted();
      const d = (await r.json().catch(() => ({}))) as { error?: string };
      setError(d.error ?? `${r.status} ${r.statusText}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  };
  return (
    <dialog className="composer confirm" ref={dialog} aria-labelledby="delete-heading" onClose={onClose} onCancel={e => { if (busy) e.preventDefault(); }} onKeyDown={e => e.stopPropagation()}>
      <h2 id="delete-heading">Delete “{t.title}”?</h2>
      <p>This permanently removes task #{t.id} and its history from the board. Use Cancel instead to keep the card.</p>
      {subtasks > 0 && <p className="warn"><TriangleAlert /> {subtasks} subtask{subtasks === 1 ? " is" : "s are"} deleted with it.</p>}
      <p>Its worktree and local branch are removed if present. Any pull request on GitHub is left untouched.</p>
      {error && <p role="alert">{error}</p>}
      <div className="composer-options">
        <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>Keep</button>
        <button type="button" className="danger" disabled={busy} onClick={remove}>{busy ? "Deleting…" : "Delete"}</button>
      </div>
    </dialog>
  );
}

function PollView({ poll: initial }: { poll: Poll }) {
  const [poll, setPoll] = useState(initial);
  useEffect(() => setPoll(initial), [initial]);
  const [me, setMe] = useState<number[]>([]);
  const open = poll.status === "open";
  const counts = poll.options.map((_, i) => poll.votes.filter((v) => v.option === i).length);
  const total = poll.votes.length;
  const voters = new Set(poll.votes.map((v) => v.voter)).size;
  const act = async (path: string, body: object) => {
    const r = await fetch(`/api/polls/${poll.id}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const d = (await r.json().catch(() => ({}))) as { error?: string; poll?: Poll } & Partial<Poll>;
    if (!r.ok) return alert(d.error ?? r.statusText);
    setPoll(d.poll ?? (d as Poll));
  };
  const pick = (i: number) => {
    const next = poll.multi ? (me.includes(i) ? me.filter((x) => x !== i) : [...me, i]) : [i];
    setMe(next);
    act("vote", { options: next });
  };
  return (
    <div className={`poll ${poll.status}`}>
      <div className="q"><ChartColumn /> {poll.question}{poll.multi && open && <span className="hint-inline"> · choose any</span>}</div>
      {poll.options.map((o, i) => (
        <button
          key={i} type="button" disabled={!open}
          className={`opt ${me.includes(i) ? "mine" : ""} ${!open && poll.result?.split(", ").includes(o) ? "won" : ""}`}
          onClick={() => pick(i)}
        >
          <span className="bar" style={{ width: total ? `${(counts[i]! / total) * 100}%` : 0 }} />
          <span className="label">{o}</span>
          <span className="count">{counts[i]}</span>
        </button>
      ))}
      <div className="poll-foot">
        <span>{open ? `${voters} voted` : `Closed · ${poll.result}`}</span>
        {open && <button type="button" className="quiet" disabled={!total} onClick={() => act("close", {})}>Send result to agent</button>}
      </div>
    </div>
  );
}

function Question({ t }: { t: Task }) {
  const [answer, setAnswer] = useState("");
  if (t.poll) return <PollView poll={t.poll} />;
  if (!t.question) return null;
  return (
    <form className="question" onSubmit={(e) => { e.preventDefault(); if (answer.trim()) { task(t.id, "answer", { message: answer.trim() }); setAnswer(""); } }}>
      <div className="q"><CircleHelp /> {t.question}</div>
      <input value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Answer…" />
    </form>
  );
}

function TaskTitle({ title }: { title: string }) {
  const match = /^\[(P[012])\]\s*/.exec(title);
  if (!match) return title;

  return <>
    <span className={`priority ${match[1]}`}><span className="sr-only">Priority </span>{match[1]}</span>{" "}
    {title.slice(match[0].length)}
  </>;
}

// Short "Queued · 3/3 running · #2" for the card; the server's long form stays in the tooltip.
export function queuedLabel(slot: string | null) {
  const long = `Queued, ${slot ?? "waiting for a slot"}`;
  if (!slot) return { short: "Queued", long };
  const running = /\((\d+\/\d+) running/.exec(slot)?.[1] ?? /(\d+) of (\d+) resolving/.exec(slot)?.slice(1, 3).join("/");
  const position = /position (\d+)$/.exec(slot)?.[1];
  const short = ["Queued", running && `${running} ${/resolving/.test(slot) ? "resolving" : "running"}`, position && `#${position}`].filter(Boolean).join(" · ");
  return { short, long };
}

function queuedReason(t: Task, all: Map<string, Task>, onOpen: (id: string) => void): React.ReactNode {
  if (t.blocked_by.length) return <>Queued · waiting for {t.blocked_by.map((id, i) => <Fragment key={id}>{i > 0 && ", "}<TaskLink id={id} onOpen={onOpen}>{all.get(id)?.title ?? "#" + id}</TaskLink></Fragment>)}</>;
  return queuedLabel(t.slot).short;
}

function QueuedBadge({ t, all, onOpen }: { t: Task; all: Map<string, Task>; onOpen: (id: string) => void }) {
  const [error, setError] = useState<string | null>(null);
  if (!t.waiting) return null;
  const cancel = async () => { setError(null); setError(await post(`/api/tasks/${t.id}/cancel-queue`)); };
  return <>
    <Chip className="session waiting" title={`${queuedLabel(t.slot).long}\nAgent starts once its dependencies are done and a concurrency slot is free`} icon={<Hourglass />}
      action={<button className="chip-action" title="Remove this task from the launch queue" aria-label="Cancel queue" onClick={cancel}><X /></button>}>{queuedReason(t, all, onOpen)}</Chip>
    {error && <ErrorBanner onDismiss={() => setError(null)}>{error}</ErrorBanner>}
  </>;
}

function PickupBadge({ t }: { t: Task }) {
  const hint = pickupHint(t);
  if (!hint) return null;
  const icon = hint.tone === "human" ? <User /> : hint.tone === "ready" ? <Bot /> : <Hourglass />;
  const title = hint.tone === "human" ? "Assigned to a person; agents skip it. Unassign to let an agent pick it up."
    : hint.tone === "ready" ? "An agent starts on this card as soon as the scheduler runs. Drag it to Backlog to stop that."
    : "Pickup is queued. Drag the card to Backlog to cancel it.";
  return <Chip className={`session pickup ${hint.tone}`} title={`${hint.text}\n${title}`} icon={icon}>{hint.text}</Chip>;
}

function NestedChild({ t, selected, onSelect, onReorder }: { t: Task; selected: boolean; onSelect: (id: string) => void; onReorder?: (id: string, direction: -1 | 1) => void }) {
  const [showChat, setShowChat] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [agent] = useProjectAgent(t.project_id);
  const el = useRef<HTMLLIElement>(null);
  useEffect(() => { if (selected) el.current?.scrollIntoView({ block: "nearest" }); }, [selected]);
  const s = t.session;
  const live = s !== null && s.status !== "exited";
  const needsAnswer = t.question !== null || (t.poll !== null && t.poll.status === "open");
  const run = async () => {
    setError(null);
    setLaunching(true);
    const model = localStorage.getItem(`tt.model.${t.project_id ?? "global"}.${agent}`) || undefined;
    const err = await post(`/api/tasks/${t.id}/launch`, { agent, model });
    setLaunching(false);
    if (err) setError(`Launch failed: ${err}`);
  };
  const cls = ["nested-child", t.status, selected && "selected", dragging && "dragging", needsAnswer && "needs-answer"].filter(Boolean).join(" ");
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
        <button className="title" onClick={() => onSelect(t.id)} title="Open details"><TaskTitle title={t.title} /></button>
        {live ? <RunState session={s} /> : <span className={`badge ${needsAnswer ? "warn" : ""}`}>{childReason(t)}</span>}
        <Avatar id={t.assignee} />
        {!live && !t.waiting && t.status !== "done" && t.status !== "cancelled" &&
          <button className="quiet" disabled={launching} title={`Run with ${AGENT_NAMES[agent]}`} onClick={run}>{launching ? "Starting…" : "Run"}</button>}
        {t.status !== "cancelled" && <button className="quiet" aria-pressed={showChat} onClick={() => setShowChat(v => !v)}>Chat</button>}
      </div>
      {error && <ErrorBanner onDismiss={() => setError(null)}>{error}</ErrorBanner>}
      {showChat && <TaskChat id={t.id} live={live} />}
    </li>
  );
}

function NestedChildren({ parent, children, selectedId, onSelect, onReorder, line }: { parent: Task; children: Task[]; selectedId: string | null; onSelect: (id: string) => void; onReorder?: (id: string, direction: -1 | 1) => void; line?: string | null }) {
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
        if (toggle) { e.preventDefault(); task(t.id, "status", { status: toggle.status }); }
      }}>
      {(project || parent) && <div className="parent">{[project?.name, parent?.title].filter(Boolean).join(" › ")}</div>}
      <div className="card-head">
        <button ref={titleEl} className="title" onClick={(e) => { if (onPick && (e.shiftKey || e.metaKey || e.ctrlKey)) onPick(t.id, e); else onSelect(t.id); }} {...titleTip.handlers}><TaskTitle title={t.title} /></button>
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
      {nested.length > 0 && <NestedChildren parent={t} children={nested} selectedId={selectedId} onSelect={onSelect} onReorder={onReorder} line={line} />}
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
      <div className="card-foot">
        {t.status !== "cancelled" && <ChatButton t={t} open={showChat} toggle={() => setShowChat((v) => !v)} />}
        <div className="artifacts">
          {chips.map((a) => prNumber(a.url)
            ? <a key={a.url} href={a.url} target="_blank" rel="noreferrer" className="pr-artifact" title={a.url}><PrStatusChip pr={a.pr} url={a.url} /><span>#{prNumber(a.url)}</span></a>
            : <a key={a.url} href={a.url} target="_blank" rel="noreferrer">{a.label ?? a.url.replace(/^https?:\/\//, "")}</a>)}
        </div>
        <span className="time" title={new Date(t.updated_at).toLocaleString()}>{ago(t.updated_at)}</span>
      </div>
      {showLog && s && <Log id={s.id} live={live} />}
      {showChat && <TaskChat id={t.id} live={live} />}
      {t.status !== "cancelled" && <TaskActions t={t} card pendingSubtasks={subtasks.filter((c) => c.status !== "done" && c.status !== "cancelled").length} />}
    </div>
  );
}

function FollowUp({ id, live }: { id: string; live: boolean }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const send = async () => {
    const m = text.trim();
    if (!m || sending) return;
    setSending(true);
    const err = await post(`/api/tasks/${id}/message`, { message: m });
    setSending(false);
    if (err) return alert(err);
    setText("");
  };
  return (
      <form className="task-chat-input" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <textarea aria-label="Task follow-up" rows={2} value={text} disabled={sending}
          placeholder={live ? "Send after this run…" : "Tell the agent what to do next…"}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }} />
        <button className="primary" type="submit" disabled={sending || !text.trim()}>Send</button>
      </form>
  );
}

// Windowed lists remount rows as they scroll, so the parsed HTML is kept across mounts.
const markdownCache = new Map<string, string>();
const renderMarkdown = (text: string) => {
  let html = markdownCache.get(text);
  if (html === undefined) {
    html = DOMPurify.sanitize(marked.parse(text, { async: false }), {
      ALLOWED_TAGS: "p br strong em del blockquote pre code ul ol li h1 h2 h3 h4 h5 h6 hr a table thead tbody tr th td".split(" "),
      ALLOWED_ATTR: ["href", "title"],
      ALLOWED_URI_REGEXP: /^https?:\/\//i,
    });
    if (markdownCache.size >= 2000) markdownCache.delete(markdownCache.keys().next().value!);
    markdownCache.set(text, html);
  }
  return html;
};

const Markdown = memo(function Markdown({ text }: { text: string }) {
  const html = renderMarkdown(text);
  return <div className="task-md" dangerouslySetInnerHTML={{ __html: html }} />;
});

interface Run { id: string; agent: Agent; status: string; started_at: string }
interface Changes { branch: string; url: string | null; base?: string; diff?: string; error?: string }

function RunLog({ run, focused }: { run: Run; focused: boolean }) {
  const [open, setOpen] = useState(focused);
  return <details open={open} onToggle={e => setOpen(e.currentTarget.open)} ref={el => { if (focused) el?.scrollIntoView({ block: "nearest" }); }}>
    <summary>{AGENT_NAMES[run.agent]} · {run.id} · {run.status} · {new Date(run.started_at).toLocaleString()}</summary>
    {open && <><small>Latest 200 lines</small><Log id={run.id} live={run.status !== "exited"} /></>}
  </details>;
}

function Diff({ changes }: { changes: Changes | null | undefined }) {
  if (changes === undefined) return <SkeletonLines n={3} />;
  if (!changes) return <p>No local task branch found.</p>;
  if (changes.error) return <p>{changes.error}</p>;
  if (!changes.diff) return <p>No tracked changes since branching from {changes.base}.</p>;
  return <>
    <p>Tracked changes since branching from <code>{changes.base}</code></p>
    {changes.diff.split(/^diff --git /m).filter(Boolean).map((file, i) => {
      const [name, ...lines] = file.split("\n");
      return <details key={name} open={i === 0}>
        <summary>{name?.replace(/^a\/.*? b\//, "")}</summary>
        <pre>{lines.map((line, j) => <div key={j} className={line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : ""}>{line || " "}</div>)}</pre>
      </details>;
    })}
  </>;
}

function DepLink({ id, all, onOpen }: { id: string; all: Map<string, Task>; onOpen: (id: string) => void }) {
  const title = all.get(id)?.title ?? "#" + id;
  return <TaskLink id={id} onOpen={onOpen}><span title={title}>{title}</span></TaskLink>;
}

function ChildReason({ t, all, onOpen }: { t: Task; all: Map<string, Task>; onOpen: (id: string) => void }) {
  const deps = waitingOn(t);
  if (!deps.length) return childReason(t);
  return <>Queued · waiting for {deps.map((id, i) => <Fragment key={id}>{i > 0 && ", "}<DepLink id={id} all={all} onOpen={onOpen} /></Fragment>)}</>;
}

function DependsOn({ t, all, onOpen }: { t: Task; all: Map<string, Task>; onOpen: (id: string) => void }) {
  const [editing, setEditing] = useState(false);
  const siblings = siblingsOf(t, all);
  const deps = t.depends_on ?? [];
  const toggle = (id: string, on: boolean) => task(t.id, "dependencies", { depends_on: on ? [...deps, id] : deps.filter((d) => d !== id) });
  if (!siblings.length) return null;
  return <span className="depends-on">
    {deps.length > 0 && <small>after {deps.map((id, i) => <Fragment key={id}>{i > 0 && ", "}<DepLink id={id} all={all} onOpen={onOpen} /></Fragment>)}</small>}
    <button type="button" className="quiet" aria-expanded={editing} aria-label={`Set what ${t.title} runs after`} onClick={() => setEditing((v) => !v)}>{editing ? "Done" : deps.length ? "Edit" : "Runs after…"}</button>
    {editing && <ul className="dependency-picker">
      {siblings.map((sib) => <li key={sib.id}><label>
        <input type="checkbox" checked={deps.includes(sib.id)} onChange={(e) => toggle(sib.id, e.target.checked)} /> {sib.title} <span className="detail-id">#{sib.id}</span>
      </label></li>)}
    </ul>}
  </span>;
}

export interface DetailFocus { id: string; tab: "Activity" | "Logs"; run?: string }

function TaskDetail({ t, parents, project, focus, onClose, onOpen }: { t: Task; parents: Map<string, Task>; project?: Project; focus?: DetailFocus; onClose: () => void; onOpen: (id: string) => void }) {
  const parent = t.parent_id ? parents.get(t.parent_id) : null;
  const s = t.session;
  const live = s !== null && s.status !== "exited";
  const children = [...parents.values()].filter((c) => c.parent_id === t.id);
  const col = COLUMNS.find((c) => c.status === t.status);
  const [tab, select] = useState<string>(focus?.tab ?? "Activity");
  const [activity, setActivity] = useState<{ items: ConversationItem[]; runs: Run[] }>();
  const [changes, setChanges] = useState<Changes | null>();
  const [error, setError] = useState("");
  const body = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const win = useWindow(body, list, tab === "Activity" ? activity?.items.length ?? 0 : 0, 72);
  useEffect(() => {
    let stop = false;
    let timer: number;
    async function refresh() {
      try {
        const response = await fetch('/api/tasks/' + t.id + (tab === "Changes" ? "/changes" : "/activity"));
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!stop) {
          if (tab === "Changes") setChanges(data);
          else setActivity(data);
          setError("");
        }
      } catch {
        if (!stop) setError("Could not load " + tab + ". Retrying…");
      }
      if (!stop) timer = window.setTimeout(refresh, live ? 3000 : 8000);
    }
    refresh();
    return () => { stop = true; clearTimeout(timer); };
  }, [tab, t.id, live]);
  const pr = latestPr(t);
  const branch = changes?.branch ?? "task/" + t.id;
  const branchUrl = changes?.url ?? pr?.url.replace(/\/pull\/.*$/, "/tree/" + branch);
  return (
    <aside className="detail">
      <div className="detail-head">
        <span className="detail-id">#{t.id}</span>
        <button className="quiet close" onClick={onClose} title="Close (Esc)"><X /></button>
      </div>
      <div className="detail-body" ref={body}>
        <div className="parent">
          {project?.name}{project && parent && " › "}
          {parent && <TaskLink id={parent.id} onOpen={onOpen}>{parent.title}</TaskLink>}
        </div>
        <h2><TaskTitle title={t.title} /></h2>
        <ChildProgress parent={t} tasks={children} />
        <div className="order"><DependsOn t={t} all={parents} onOpen={onOpen} /></div>
        <div className="meta">
        <span className={`status-pill ${t.status}`}>{col?.title ?? t.status}</span>
          <Actor id={t.assignee} />
          {s && <span className={`agent-type ${s.agent}`}>{AGENT_NAMES[s.agent]}</span>}
          {live && s && <span className="badge">{s.model || "default"}</span>}
          {s && <span className={`session ${s.status}`} title={s.status === "exited" ? `exit code ${s.exit_code ?? "none"}` : undefined}>{outcome(s).text}</span>}
          {t.next_in_line ? <span className="session waiting" title="A chat message is queued; it takes the next slot that frees"><Hourglass /> Waiting for a slot, next in line</span>
            : <QueuedBadge t={t} all={parents} onOpen={onOpen} />}
          <PickupBadge t={t} />
          <AutoMergeToggle t={t} />
          <span className="time" title={t.updated_at}>{ago(t.updated_at)}</span>
        </div>
        {t.merge && <div className="merge-history">
          Last {t.merge.auto ? "auto-merge" : "merge"} attempt · <a href={t.merge.url} target="_blank" rel="noreferrer">{t.merge.outcome}</a>
          {t.merge.reason && <div>{t.merge.reason}</div>}
        </div>}
        <div className="artifacts">
          {(s || pr || changes || t.artifacts.some(a => a.url === branch)) &&
            (branchUrl ? <a href={branchUrl} target="_blank" rel="noreferrer">{branch} <ArrowUpRight /></a>
              : <code>{branch}</code>)}
          {t.artifacts.filter(a => a.url !== branch).map(a => /^https?:\/\//i.test(a.url)
            ? <a key={a.url} href={a.url} target="_blank" rel="noreferrer" title={a.url} className={prNumber(a.url) ? "pr-link" : ""}>
                {prNumber(a.url) && <GitPullRequest />}<span className="name">{prNumber(a.url) ? `#${prNumber(a.url)}` : a.label ?? a.url.replace(/^https?:\/\/(github\.com\/)?/, "")}</span>
                {prNumber(a.url) && <PrStatusChip pr={a.pr} url={a.url} autoMerge={t.auto_merge_effective} />}<ArrowUpRight />
              </a>
            : <code key={a.url}>{a.label ?? a.url}</code>)}
        </div>
        {pr?.pr && (conflictLabel(pr.pr) || pr.pr.error) && <div className="merge-history">
          {conflictLabel(pr.pr) && <div>{conflictLabel(pr.pr)} · GitHub reported conflicts with the base branch {ago(pr.pr.fetched_at)}.</div>}
          {pr.pr.error && <div>PR refresh failed · {pr.pr.error}</div>}
        </div>}
        <Question t={t} />
        <TaskActions t={t} subtasks={children.length} pendingSubtasks={children.filter((c) => c.status !== "done" && c.status !== "cancelled").length} onDeleted={onClose} />
        <div className="task-tabs">
          {["Activity", "Changes", "Logs"].map(name => <button key={name} aria-pressed={tab === name} onClick={() => select(name)}>{name}</button>)}
        </div>
        {error && <p role="alert">{error}</p>}
        {tab === "Changes" ? <Diff changes={changes} /> : tab === "Logs" ?
          !activity ? <SkeletonLines n={2} /> : activity.runs.length ?
            activity.runs.map(run => <RunLog key={run.id} run={run} focused={run.id === focus?.run} />) : <p>No sessions yet.</p>
          : <>
        {t.description && <Markdown text={t.description} />}
        {children.length > 0 && (
          <div className="section"><h3>Subtasks <span className="n">{children.filter((c) => c.status === "done").length}/{children.length}</span></h3>
            <ol className="subtasks">{orderChildren(children).map((c) => <li key={c.id} className={c.status}>
              <TaskLink id={c.id} onOpen={onOpen} className="title">{c.title}</TaskLink>
              <div className="meta">
                <span className={`status-pill ${c.status}`}>{COLUMNS.find((col) => col.status === c.status)?.title ?? c.status}</span>
                <Actor id={c.assignee} />
                {c.session && <span className={`agent-type ${c.session.agent}`}>{AGENT_NAMES[c.session.agent]}</span>}
                <span className="detail-id">#{c.id}</span>
                <small className="reason"><ChildReason t={c} all={parents} onOpen={onOpen} /></small>
                <DependsOn t={c} all={parents} onOpen={onOpen} />
              </div>
            </li>)}</ol>
          </div>
        )}
        <ol className="timeline" ref={list}>
          {win.padTop > 0 && <li className="pad" style={{ height: win.padTop }} aria-hidden />}
          {activity?.items.slice(win.start, win.end).map((item, k) => <li key={win.start + k} ref={win.measure(win.start + k)}>
            <strong>{item.role === "queued" ? "Queued" : actorName(item.actor)}</strong>
            {item.kind && <span> · {item.kind.replace("_", " ")}</span>}
            {item.at && <time dateTime={item.at}>{new Date(item.at).toLocaleString()}</time>}
            {item.poll && item.poll.id !== t.poll?.id ? <PollView poll={item.poll} /> : <Markdown text={item.text} />}
          </li>)}
          {win.padBottom > 0 && <li className="pad" style={{ height: win.padBottom }} aria-hidden />}
        </ol>
        {!activity && !error && <SkeletonLines n={3} />}
        </>}
      </div>
      {t.status !== "cancelled" && <FollowUp id={t.id} live={live} />}
    </aside>
  );
}

function subscribeAgent(refresh: () => void) {
  window.addEventListener("agent-change", refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener("agent-change", refresh);
    window.removeEventListener("storage", refresh);
  };
}

function useProjectAgent(projectId?: string | null) {
  const key = projectId ? `tt.agent.${projectId}` : "tt.agent";
  const agent = useSyncExternalStore(subscribeAgent, () =>
    (localStorage.getItem(key) ?? localStorage.getItem("tt.agent")) === "codex" ? "codex" : "claude");
  return [agent, (value: Agent) => {
    localStorage.setItem(key, value);
    window.dispatchEvent(new Event("agent-change"));
  }] as const;
}

function ActivityOverview({ tasks, limits, openTask }: { tasks: Task[]; limits: Limits | null; openTask: (id: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10000);
    return () => clearInterval(timer);
  }, []);
  const groups = (["Running", "Awaiting input", "Completed", "Failed"] as const).map(label =>
    tasks.filter(t => activity(t, now) === label));
  const [running, waiting, completed] = groups;
  const resolving = running.filter(t => t.session?.resolving).length;
  const working = running.length - resolving;
  return <>
    <button className="activity-counts" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
      {working}{limits && ` of ${limits.max_sessions}`} running · {resolving}{limits && ` of ${limits.max_resolvers}`} resolving · {waiting.length} awaiting input · {completed.length} completed (24h)
    </button>
    <dialog className="activity" ref={dialog} aria-labelledby="activity-title" onKeyDown={e => e.stopPropagation()}>
      <button style={{ float: "right" }} aria-label="Close activity" onClick={() => dialog.current?.close()}><X /></button>
      <h2 id="activity-title">Agent activity</h2>
      <p>All projects · Latest run per task · Live status and runs ended in the last 24 hours</p>
      {groups.every(group => !group.length) && <p>No recent activity</p>}
      {groups.flat().map(t => {
        const s = t.session;
        const seconds = s && Math.max(0, Math.floor(((s.ended_at ? Date.parse(s.ended_at) : now) - Date.parse(s.started_at)) / 1000));
        return <button key={t.id} onClick={() => { dialog.current?.close(); openTask(t.id); }}>
          <span>{s ? AGENT_NAMES[s.agent] + " " + s.id : t.assignee ?? "Unassigned"} · {activity(t, now)}
            {seconds !== null && <> · {Math.floor(seconds / 60)}m {seconds % 60}s elapsed</>}</span>
          <strong>{t.title} <ArrowUpRight /></strong>
          <span>{t.question || t.poll?.question || t.last_update || "No update yet"}</span>
        </button>;
      })}
    </dialog>
  </>;
}

interface CleanupItem { kind: "worktree" | "branch" | "stale"; name: string; path: string | null; size: number | null; task_id: string | null; reason: string }
interface SweepResult { removed: string[]; patches: string[]; errors: string[]; summary: string }

const fmtSize = (n: number) => n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(0)} KB` : n < 1 << 30 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${(n / (1 << 30)).toFixed(2)} GB`;

function useProjectCleanup(project: Project | undefined) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<CleanupItem[] | null>(null);
  const [result, setResult] = useState<SweepResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = async () => {
    if (!project) return;
    setItems(null); setResult(null); setError(null);
    dialog.current?.showModal();
    const r = await fetch(`/api/projects/${project.id}/cleanup`);
    const body = await r.json().catch(() => ({})) as CleanupItem[] | { error?: string };
    if (!r.ok || !Array.isArray(body)) return setError((body as { error?: string }).error ?? "Could not load the preview.");
    setItems(body);
  };
  const run = async () => {
    setBusy(true);
    const r = await fetch(`/api/projects/${project!.id}/cleanup`, { method: "POST" });
    const body = await r.json().catch(() => ({})) as SweepResult & { error?: string };
    setBusy(false);
    if (!r.ok) return setError(body.error ?? "Cleanup failed.");
    setResult(body);
  };
  const total = items?.reduce((n, i) => n + (i.size ?? 0), 0) ?? 0;
  const element = project && <dialog className="composer cleanup" ref={dialog} aria-labelledby="cleanup-heading" onCancel={e => { if (busy) e.preventDefault(); }}>
      <form onSubmit={e => { e.preventDefault(); if (!busy) void run(); }}>
        <strong id="cleanup-heading">Clean up {project.name}</strong>
        {error && <div role="alert">{error}</div>}
        {!error && items === null && <small>Looking for leftovers…</small>}
        {result ? <>
          <div>{result.summary}</div>
          {result.patches.length > 0 && <ul className="cleanup-list">{result.patches.map(p => <li key={p}>Uncommitted changes saved to <code>{p}</code></li>)}</ul>}
          {result.errors.length > 0 && <ul className="cleanup-list" role="alert">{result.errors.map(e => <li key={e}>{e}</li>)}</ul>}
        </> : items && (items.length === 0 ? <div>Nothing to clean up.</div> : <>
          <ul className="cleanup-list">
            {items.map(i => <li key={`${i.kind}:${i.name}`}>
              <span className="badge">{i.kind}</span> <code>{i.name}</code>{i.size !== null && <> · {fmtSize(i.size)}</>}
              <small>{i.reason}{i.task_id ? ` · #${i.task_id}` : ""}</small>
            </li>)}
          </ul>
          <small>{items.length} item{items.length === 1 ? "" : "s"}{total ? ` · ${fmtSize(total)} on disk` : ""} · Uncommitted changes are saved as patch files first. The main checkout is never touched.</small>
        </>)}
        <div className="composer-options">
          <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>{result || items?.length === 0 ? "Close" : "Cancel"}</button>
          {!result && items && items.length > 0 && <button className="danger" disabled={busy}>{busy ? "Cleaning…" : `Remove ${items.length} item${items.length === 1 ? "" : "s"}`}</button>}
        </div>
      </form>
    </dialog>;
  return { open: () => void open(), dialog: element };
}

function MenuButton({ label, icon, badge = 0, align = "end", className = "", children }: {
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

function AttentionToggle({ count, on, onToggle }: { count: number; on: boolean; onToggle: () => void }) {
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

export interface Limits { max_sessions: number; max_per_goal: number; max_resolvers: number }

function LimitInput({ label, title, value, onSave }: { label: string; title: string; value: number; onSave: (n: number) => Promise<void> }) {
  const [draft, setDraft] = useState(String(value));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setDraft(String(value)), [value]);
  const commit = async () => {
    const n = Number(draft);
    if (n === value) return setError(null);
    try { await onSave(n); setError(null); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  return <label className="limit" title={title}>
    {label} <input className="input" type="number" min={1} max={20} step={1} value={draft} aria-invalid={error ? true : undefined}
      onChange={e => setDraft(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void commit(); } }} />
    {error && <small role="alert">{error}</small>}
  </label>;
}

export interface ComposerHandle { open: () => void }

function TaskComposer({ ref, active, projects, models, limits, saveLimits, toggleAutoMerge, toggleAutoResolve, toggleReserveChatSlot, toggleAutoUpdateMain, setUpdateCommand, setCodexModel }: {
  ref?: Ref<ComposerHandle>;
  active?: Project;
  projects: Project[];
  models: ReturnType<typeof useModels>;
  limits: Limits | null;
  saveLimits: (patch: Partial<Limits>) => Promise<void>;
  toggleAutoMerge: (project: Project, enabled: boolean) => Promise<void>;
  toggleAutoResolve: (project: Project, enabled: boolean) => Promise<void>;
  toggleReserveChatSlot: (project: Project, enabled: boolean) => Promise<void>;
  toggleAutoUpdateMain: (project: Project, enabled: boolean) => Promise<void>;
  setUpdateCommand: (project: Project, command: string) => Promise<void>;
  setCodexModel: (project: Project, model: string) => Promise<void>;
}) {
  const [destination, setDestination] = useState("");
  const project = active ?? (projects.length === 1 ? projects[0] : projects.find(p => p.id === destination));
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const [agent, pickAgent] = useProjectAgent(project?.id);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const open = () => {
    if (dialog.current?.open) return;
    dialog.current?.showModal();
    title.current?.focus();
  };
  useImperativeHandle(ref, () => ({ open }));

  return <>
    <button className="primary" onClick={open}><Plus /> New task</button>
    <dialog className="composer" ref={dialog} aria-labelledby="composer-heading"
      onCancel={e => { if (saving) e.preventDefault(); }}
      onClose={() => { if (title.current) title.current.value = ""; const description = dialog.current?.querySelector("textarea"); if (description) description.value = ""; setError(null); }}>
      <form onKeyDown={e => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.currentTarget.requestSubmit();
        }
      }} onSubmit={async e => {
        e.preventDefault();
        if (saving) return;
        const data = new FormData(e.currentTarget);
        const name = String(data.get("title")).trim();
        if (!name) return setError("Enter a title.");
        setSaving(true);
        const err = await post("/api/tasks", {
          project: project?.id, title: name, description: String(data.get("description")).trim(), status: ready ? "todo" : "backlog",
        });
        setSaving(false);
        if (err) setError(err);
        else dialog.current?.close();
      }}>
        <strong id="composer-heading">New task{active && ` in ${active.name}`}</strong>
        {!active && projects.length > 0 && <select className="input" aria-label="Project" required disabled={saving}
          value={project?.id ?? ""} onChange={e => setDestination(e.target.value)}>
          <option value="" disabled>Select a project</option>
          {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>}
        <input className="input" ref={title} name="title" placeholder="Task title" aria-label="Task title" required disabled={saving} />
        <textarea className="input" name="description" placeholder="Description (optional)" aria-label="Description" disabled={saving} />
        <label className="ready-toggle" title="Todo cards without a person assigned start an agent automatically when a slot is free">
          <input type="checkbox" checked={ready} disabled={saving} onChange={e => setReady(e.target.checked)} /> Ready for pickup
          <small>{ready ? "Goes to Todo; an agent starts when a slot is free" : "Goes to Backlog; nothing starts until you move it to Todo"}</small>
        </label>
        <small>{project ? "Project defaults" : "Defaults"} · Changes save immediately</small>
        <div className="composer-options">
          <label>Agent <select disabled={!project && projects.length > 0} className="input" value={agent} onChange={e => pickAgent(e.target.value as Agent)}>
            {Object.entries(AGENT_NAMES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          {project && (
            <label className="auto-merge" title="Default for new tasks: squash-merge their PR as soon as checks pass and there are no conflicts, without waiting for a review">
              <input type="checkbox" checked={project.auto_merge} onChange={(e) => toggleAutoMerge(project, e.target.checked).catch(() => alert("Could not save auto-merge"))} /> Auto-merge
              <span className={`badge auto-merge-state ${project.auto_merge ? "ok" : ""}`} aria-live="polite">{project.auto_merge ? "On" : "Off"}</span>
            </label>
          )}
          {project && (
            <label className="auto-merge" title="When a PR in review conflicts with master, start a conflict-resolution agent ahead of other work (at most 2 attempts per master commit)">
              <input type="checkbox" checked={project.auto_resolve} onChange={(e) => toggleAutoResolve(project, e.target.checked).catch(() => alert("Could not save auto-resolve"))} /> Auto-resolve conflicts
              <span className={`badge auto-merge-state ${project.auto_resolve ? "ok" : ""}`} aria-live="polite">{project.auto_resolve ? "On" : "Off"}</span>
            </label>
          )}
          {project && (
            <label className="auto-merge" title="Keep one agent slot free for human chat messages; automatic pickups and scheduled work use one slot fewer">
              <input type="checkbox" checked={project.reserve_chat_slot} onChange={(e) => toggleReserveChatSlot(project, e.target.checked).catch(() => alert("Could not save reserve slot"))} /> Reserve one slot for chat
              <span className={`badge auto-merge-state ${project.reserve_chat_slot ? "ok" : ""}`} aria-live="polite">{project.reserve_chat_slot ? "On" : "Off"}</span>
            </label>
          )}
          {project && (
            <label className="auto-merge" title="After a task's PR merges, fetch origin and fast-forward master in the project checkout; skipped when master is not checked out, the tree is dirty or the branch has diverged">
              <input type="checkbox" checked={project.auto_update_main} onChange={(e) => toggleAutoUpdateMain(project, e.target.checked).catch(() => alert("Could not save auto-update"))} /> Auto-update main after merge
              <span className={`badge auto-merge-state ${project.auto_update_main ? "ok" : ""}`} aria-live="polite">{project.auto_update_main ? "On" : "Off"}</span>
            </label>
          )}
          {project && <UpdateCommandInput key={`cmd-${project.id}`} project={project} save={setUpdateCommand} />}
          {!active && projects.length > 1 && project &&
            <ModelPicker key={project.id} project={project} models={models} save={setCodexModel} />}
        </div>
        {limits && <div className="composer-options limits">
          <small>All projects · 1..20 · Lowering a cap never stops running agents</small>
          <LimitInput label="Max parallel agents" title="How many agent sessions may run at once across all projects" value={limits.max_sessions} onSave={n => saveLimits({ max_sessions: n })} />
          <LimitInput label="Max parallel agents per parent task" title="How many sessions may run at once under one root task" value={limits.max_per_goal} onSave={n => saveLimits({ max_per_goal: n })} />
          <LimitInput label="Max parallel conflict resolvers" title="Reserved pool for conflict-resolution sessions; they neither count against nor use the caps above" value={limits.max_resolvers} onSave={n => saveLimits({ max_resolvers: n })} />
        </div>}
        {error && <div role="alert">{error}</div>}
        <div className="composer-options">
          <small>⌘/Ctrl + Enter · {ready ? "Agent picks it up" : "No agent starts"}</small>
          <button type="button" disabled={saving} onClick={() => dialog.current?.close()}>Cancel</button>
          <button className="primary" disabled={saving}>{saving ? "Creating…" : "Create task"}</button>
        </div>
      </form>
    </dialog>
  </>;
}

function UpdateCommandInput({ project, save }: { project: Project; save: (p: Project, command: string) => Promise<void> }) {
  const [value, setValue] = useState(project.update_command ?? "");
  const [error, setError] = useState("");
  const commit = () => save(project, value).then(() => setError(""), (e: Error) => setError(e.message));
  return (
    <label className="update-command" title="Shell command run in the project checkout after master is fast-forwarded, e.g. npm ci && npm run build; output shows on the Git page">
      After update, run
      <input className="input" value={value} placeholder="npm ci && npm run build" aria-label="Command to run after master is updated" disabled={!project.auto_update_main}
        onChange={(e) => setValue(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }} />
      {error && <small role="alert">{error}</small>}
    </label>
  );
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

function BulkBar({ tasks, project, board, onMove, onStatus, onCancel, onDelete, onRun, onClear }: {
  tasks: Task[]; project: Project | null; board: RefObject<HTMLDivElement | null>; onMove: (status: Status) => void; onStatus: (items: Task[], status: Status) => void;
  onCancel: () => void; onDelete: () => void; onRun: (steps: { id: string; action: string; body: object }[]) => void; onClear: () => void;
}) {
  const [agent, pickAgent] = useProjectAgent(project?.id);
  const models = useContext(CodexModels);
  const scope = project?.id ?? "global";
  const model = useSyncExternalStore(subscribeAgent, () => localStorage.getItem(`tt.model.${scope}.${agent}`) ?? "");
  const pickModel = (next: Agent, id: string) => { localStorage.setItem(`tt.model.${scope}.${next}`, id); pickAgent(next); };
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

export const taskLink = (id: string, run?: string) => run ? `/#/task/${id}/logs/${run}` : `/#/task/${id}`;

export function parseTaskLink(hash: string): DetailFocus | null {
  const m = /^#\/task\/([^/]+)(?:\/logs(?:\/([^/]+))?)?$/.exec(hash);
  if (!m) return null;
  return { id: m[1]!, tab: m[0].includes("/logs") ? "Logs" : "Activity", run: m[2] };
}

function ColumnHead({ col, folded, count, dropping, onToggle }: { col: typeof COLUMNS[number]; folded: boolean; count: number; dropping: boolean; onToggle: () => void }) {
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

export function App() {
  const models = useModels();
  const [all, setAll] = useState<Task[] | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [assignment, setAssignment] = useState("");
  const [group, setGroup] = useState("");
  const [attention, setAttention] = useState(false);
  const [filter, setFilterState] = useState<string>(() => localStorage.getItem("tt.project") ?? "");

  useDesktopBadge(all?.filter(needsAttention).length ?? 0);
  const [connected, setConnected] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const closeToast = useCallback(() => setToast(null), []);
  useEffect(() => {
    showToast = setToast;
    return () => { showToast = () => {}; };
  }, []);
  const [page0, setPage] = useState(() => location.hash);
  useEffect(() => {
    const h = () => setPage(location.hash);
    addEventListener("hashchange", h);
    return () => removeEventListener("hashchange", h);
  }, []);
  const setFilter = (id: string) => {
    setFilterState(id);
    localStorage.setItem("tt.project", id);
    const m = /^#\/(git|canvas)\//.exec(location.hash);
    if (m) location.hash = id ? `#/${m[1]}/${id}` : "";
  };
  const layout = useLayout();
  const { selectedId, closeTask, show } = layout;
  const routed = useRef(taskIdFromPath(location.pathname));
  useEffect(() => {
    if (routed.current) show("detail", routed.current);
    routed.current = null;
    const on = () => {
      const id = taskIdFromPath(location.pathname);
      if (id) show("detail", id); else closeTask();
    };
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, [show, closeTask]);
  const closeDetail = useCallback(() => {
    if (taskIdFromPath(location.pathname)) history.pushState(null, "", "/");
    closeTask();
  }, [closeTask]);
  const [hideEmpty, setHideEmpty] = useState(false);
  const [collapsed, setCollapsed] = useState<Status[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const cleanup = useProjectCleanup(projects.find((p) => p.id === filter));
  const [draggingCard, setDraggingCard] = useState(false);
  const [dropTarget, setDropTarget] = useState<{ status: Status; before: string | null } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  const [marquee, setMarquee] = useState<{ left: number; top: number; right: number; bottom: number } | null>(null);
  const boardEl = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const mountBoard = useCallback((node: HTMLDivElement | null) => {
    boardEl.current = node;
    if (!node) return;
    const positions = scrollPositions.current;
    node.scrollLeft = positions.get(filter) ?? 0;
    for (const list of node.querySelectorAll<HTMLElement>("[data-column]")) {
      list.scrollTop = positions.get(filter + ":" + list.dataset.column) ?? 0;
    }
    return () => {
      positions.set(filter, node.scrollLeft);
      for (const list of node.querySelectorAll<HTMLElement>("[data-column]")) {
        positions.set(filter + ":" + list.dataset.column, list.scrollTop);
      }
      boardEl.current = null;
    };
  }, [filter]);
  const composer = useRef<ComposerHandle>(null);
  const search = useRef<HTMLInputElement>(null);
  const focusSearch = () => {
    setSearchOpen(true);
    search.current?.focus();
    search.current?.select();
    requestAnimationFrame(() => { if (document.activeElement !== search.current) search.current?.focus(); });
  };
  const [palette, setPalette] = useState(false);
  const focusCard = (direction: -1 | 1) => {
    const cards = [...(boardEl.current?.querySelectorAll<HTMLElement>(".card[data-task-id]") ?? [])];
    const current = document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>(".card[data-task-id]")?.dataset.taskId ?? null : null;
    const next = stepFocus(cards.map(c => c.dataset.taskId!), current, direction);
    cards.find(c => c.dataset.taskId === next)?.focus();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const shortcut = shortcutFor(e, isTyping(e.target));
      if (!shortcut) return;
      e.preventDefault();
      if (shortcut === "palette") setPalette(v => !v);
      else if (shortcut === "create") composer.current?.open();
      else if (shortcut === "search") focusSearch();
      else focusCard(shortcut === "next" ? 1 : -1);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  useEffect(() => {
    if (!picked.size) return;
    const on = (e: KeyboardEvent) => { if (e.key === "Escape") setPicked(new Set()); };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [picked.size]);
  const selected = all?.find((t) => t.id === selectedId) ?? null;
  const [focus, setFocus] = useState<DetailFocus>();
  useEffect(() => {
    const link = parseTaskLink(page0);
    if (!link || !all) return;
    const known = all.some((t) => t.id === link.id);
    if (known) {
      resetFilters();
      if (filter && all.find((t) => t.id === link.id)?.project_id !== filter) setFilter("");
      setFocus(link);
      layout.show("detail", link.id);
    }
    history.replaceState(null, "", known ? taskPath(link.id) : location.pathname);
    setPage("");
  }, [page0, all === null]);
  const taskVisible = layout.open && (layout.pinned || layout.tab === "detail");
  const chatVisible = layout.open && (layout.pinned || layout.tab === "chat");
  useEffect(() => {
    if (!taskVisible || !selectedId) return;
    const on = (e: KeyboardEvent) => { if (e.key === "Escape") closeDetail(); };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [selectedId, taskVisible, closeDetail]);

  const onCreated = (p: Project) => {
    setProjects((ps) => [...ps, p].sort((a, b) => a.name.localeCompare(b.name)));
    setFilter(p.id);
  };

  const toggleAutoMerge = async (p: Project, enabled: boolean) => {
    const r = await fetch(`/api/projects/${p.id}/auto-merge`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled }) });
    const body = (await r.json()) as Project & { error?: string };
    if (!r.ok) return alert(body.error);
    setProjects((ps) => ps.map((x) => (x.id === p.id ? body : x)));
  };

  const toggleAutoResolve = async (p: Project, enabled: boolean) => {
    const r = await fetch(`/api/projects/${p.id}/auto-resolve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled }) });
    const body = (await r.json()) as Project & { error?: string };
    if (!r.ok) return alert(body.error);
    setProjects((ps) => ps.map((x) => (x.id === p.id ? body : x)));
  };

  const toggleReserveChatSlot = async (p: Project, enabled: boolean) => {
    const r = await fetch(`/api/projects/${p.id}/reserve-chat-slot`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled }) });
    const body = (await r.json()) as Project & { error?: string };
    if (!r.ok) return alert(body.error);
    setProjects((ps) => ps.map((x) => (x.id === p.id ? body : x)));
  };

  const toggleAutoUpdateMain = async (p: Project, enabled: boolean) => {
    const r = await fetch(`/api/projects/${p.id}/auto-update-main`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled }) });
    const body = (await r.json()) as Project & { error?: string };
    if (!r.ok) return alert(body.error);
    setProjects((ps) => ps.map((x) => (x.id === p.id ? body : x)));
  };

  const setUpdateCommand = async (p: Project, command: string) => {
    if ((command.trim() || null) === p.update_command) return;
    const r = await fetch(`/api/projects/${p.id}/update-command`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ command }) });
    const body = (await r.json()) as Project & { error?: string };
    if (!r.ok) throw new Error(body.error || "Try again.");
    setProjects((ps) => ps.map((x) => (x.id === p.id ? body : x)));
  };

  const setCodexModel = async (p: Project, model: string) => {
    if ((model.trim() || null) === p.codex_model) return;
    const r = await fetch(`/api/projects/${p.id}/codex-model`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model }) });
    const body = (await r.json()) as Project & { error?: string };
    if (!r.ok) throw new Error(body.error || "Try again.");
    setProjects((ps) => ps.map((x) => (x.id === p.id ? body : x)));
  };

  const loadProjects = () => fetch("/api/projects").then((r) => r.json()).then((ps) => { setProjects(ps); setProjectsLoaded(true); });
  const [limits, setLimits] = useState<Limits | null>(null);
  const loadLimits = () => fetch("/api/settings").then((r) => r.json()).then(setLimits).catch(() => {});
  const saveLimits = async (patch: Partial<Limits>) => {
    const r = await fetch("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) });
    const body = (await r.json()) as Limits & { error?: string };
    if (!r.ok) throw new Error(body.error || "Try again.");
    setLimits(body);
  };

  useEffect(() => {
    loadProjects();
    const es = new EventSource("/api/stream");
    es.onmessage = (e) => {
      setAll(JSON.parse(e.data));
      setConnected(true);
      loadProjects();
      loadLimits();
    };
    es.onerror = () => setConnected(false);
    return () => es.close();
  }, []);

  if (!all) {
    return (
      <>
        <TopBar page="board" projects={projects} projectsLoaded={projectsLoaded} active={filter} onSelect={setFilter} connected={connected} />
        <main className="board" aria-busy>
          {COLUMNS.map((col, i) => (
            <section key={col.status} className={`column ${col.status}`}>
              <h2><span className="col-title">{col.title}</span></h2>
              <div className="cards">{Array.from({ length: [1, 2, 1, 1, 0, 2][i] }, (_, j) => <SkeletonCard key={j} />)}</div>
            </section>
          ))}
        </main>
      </>
    );
  }
  const parents = new Map(all.map((t) => [t.id, t]));
  const byId = new Map(projects.map((p) => [p.id, p]));
  const active = byId.get(filter);
  const scoped = active ? all.filter((t) => t.project_id === filter) : all;
  const matches = filterTasks(scoped, query, statusFilter, assignment);
  const flagged = matches.filter(needsAttention);
  const tasks = attention ? flagged : matches;
  const filtered = Boolean(query || statusFilter || assignment);
  function resetFilters() {
    setQuery("");
    setStatusFilter("");
    setAssignment("");
    setAttention(false);
  }
  const live = all.filter((t) => t.session && t.session.status !== "exited");
  const running = live.length;
  const counts = new Map<string, { open: number; running: number }>();
  for (const t of all) {
    const key = t.project_id ?? "";
    const c = counts.get(key) ?? { open: 0, running: 0 };
    if (t.status !== "done" && t.status !== "cancelled") c.open++;
    if (t.session && t.session.status !== "exited") c.running++;
    counts.set(key, c);
  }

  const openTask = (id: string) => {
    location.hash = "";
    if (active && parents.get(id)?.project_id !== active.id) setFilter("");
    if (location.pathname !== taskPath(id)) history.pushState(null, "", taskPath(id));
    layout.show("detail", id);
  };
  const page: PageKey = active && page0 === `#/git/${active.id}` ? "git" : active && page0 === `#/canvas/${active.id}` ? "canvas" : "board";
  const pickedTasks = all.filter((t) => picked.has(t.id));
  const pick = (id: string, e: PickEvent) => {
    if (e.shiftKey) setPicked(rangeSelect(columnOrder(id), anchor.current, id, picked));
    else if (e.metaKey || e.ctrlKey) { setPicked(toggleOne(picked, id)); anchor.current = id; }
    else { setPicked(new Set([id])); anchor.current = id; }
  };
  const extend = (id: string, direction: -1 | 1) => {
    const next = extendByArrow(columnOrder(id), anchor.current, id, direction);
    if (!next) return;
    anchor.current ??= id;
    setPicked(next.selection);
    document.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(next.focus)}"]`)?.focus();
  };
  const startMarquee = (e: React.PointerEvent) => {
    const target = e.target as Element;
    if (e.button !== 0 || target.closest(`[data-task-id], h2, h3, ${INTERACTIVE}`)) return;
    e.preventDefault();
    const origin = { x: e.clientX, y: e.clientY };
    const base = e.shiftKey || e.metaKey || e.ctrlKey ? [...picked] : [];
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - origin.x, ev.clientY - origin.y) < 4) return;
      moved = true;
      document.body.classList.add("marquee-active");
      const box = boxFrom(origin, { x: ev.clientX, y: ev.clientY });
      setMarquee(box);
      const cards = [...(boardEl.current?.querySelectorAll<HTMLElement>("[data-task-id]") ?? [])]
        .map(el => ({ id: el.dataset.taskId!, rect: el.getBoundingClientRect() }));
      setPicked(marqueeSelect(cards, box, base));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.classList.remove("marquee-active");
      setMarquee(null);
      if (!moved && !base.length) setPicked(new Set());
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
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
      const r = await fetch(`/api/tasks/${t.id}`, { method: "DELETE" });
      if (!r.ok) { alert(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `${r.status} ${r.statusText}`); break; }
      if (t.id === selectedId) closeDetail();
    }
    setPicked(new Set());
  };
  const commands: Command[] = [
    { id: "create", label: "New task", hint: "C", run: () => composer.current?.open() },
    { id: "search", label: "Search tasks", hint: "/", run: focusSearch },
    { id: "sidebar", label: `${layout.sidebarOpen ? "Hide" : "Show"} projects sidebar`, hint: "⌘B", run: layout.toggleSidebar },
    { id: "chat", label: `${chatVisible ? "Hide" : "Show"} project chat`, hint: "⌘J", run: () => layout.show("chat", undefined, true) },
    { id: "detail", label: `${taskVisible ? "Hide" : "Show"} task details`, hint: "⌘I", run: () => layout.show("detail", undefined, true) },
    { id: "attention", label: `${attention ? "Show all tasks" : "Show only tasks that need attention"} (${flagged.length})`, run: () => setAttention(!attention) },
    { id: "hide-empty", label: `${hideEmpty ? "Show" : "Hide"} empty columns`, run: () => setHideEmpty(!hideEmpty) },
    { id: "reset", label: "Reset view", run: () => { resetFilters(); setGroup(""); setHideEmpty(false); setCollapsed([]); } },
    ...(running > 0 ? [{ id: "stop-all", label: `Stop all running agents (${running})`, run: () => { if (confirm("Stop all running agents?")) post("/api/sessions/stop-all"); } }] : []),
    { id: "page-board", label: "Board", group: "Go to", run: () => { location.hash = ""; } },
    { id: "page-agents", label: "Agents", group: "Go to", run: () => { location.href = "/agents"; } },
    ...(active ? [
      { id: "page-git", label: "Git", group: "Go to", run: () => { location.hash = `#/git/${active.id}`; } },
      { id: "page-canvas", label: "Canvas", group: "Go to", run: () => { location.hash = `#/canvas/${active.id}`; } },
    ] : []),
    { id: "project-all", label: "All projects", group: "Project", run: () => setFilter("") },
    ...projects.map(p => ({ id: `project-${p.id}`, label: p.name, group: "Project", run: () => setFilter(p.id) })),
    ...scoped.filter(t => t.status !== "done" && t.status !== "cancelled").map(t => ({ id: `task-${t.id}`, label: `${t.title} · #${t.id}`, group: "Open task", run: () => openTask(t.id) })),
  ];
  const columns = COLUMNS.flatMap((col) => {
    const items = tasks.filter((t) => t.status === col.status);
    const droppable = DROPPABLE.includes(col.status);
    const hidden = (hideEmpty && !items.length) || Boolean(statusFilter && statusFilter !== col.status);
    if (hidden && !(draggingCard && droppable)) return [];
    return [{ col, items, droppable, folded: hidden || collapsed.includes(col.status) }];
  });
  return (
    <CodexModels.Provider value={models.ids}>
      <TopBar page={page} projects={projects} projectsLoaded={projectsLoaded} active={active ? filter : ""} onSelect={setFilter} connected={connected}
        left={<button className={`quiet toggle ${!layout.sidebarOpen ? "" : "on"}`} onClick={() => layout.toggleSidebar()} title="Toggle projects (⌘B)" aria-pressed={layout.sidebarOpen}><PanelLeft /></button>}
        right={<>
          <ActivityOverview tasks={all} limits={limits} openTask={(id) => { resetFilters(); openTask(id); }} />
          {running > 0 && <button className="danger" onClick={() => { if (confirm("Stop all running agents?")) post("/api/sessions/stop-all"); }}>Stop all</button>}
          <button className={`quiet toggle ${!taskVisible ? "" : "on"}`} onClick={() => layout.show("detail", undefined, true)} title="Toggle task details (⌘I)" aria-pressed={taskVisible}><PanelRight /></button>
          <button className={`quiet toggle ${!chatVisible ? "" : "on"}`} onClick={() => layout.show("chat", undefined, true)} title="Toggle chat (⌘J)" aria-pressed={chatVisible}><MessagesSquare /></button>
        </>}
      />
      {!connected && <ErrorBanner>Connection to the server lost. Reconnecting…</ErrorBanner>}
      <ToolsBanner />
      <div className={`layout ${layout.overlay ? "overlay" : ""}`} style={{ "--sidebar-w": `${layout.widths.sidebar}px`, "--right-w": `${layout.widths.right}px` } as React.CSSProperties}>
      {layout.sidebarOpen && (
        <div className="pane sidebar-pane">
          <Sidebar projects={projects} loaded={projectsLoaded} active={active ? filter : ""} counts={counts} onSelect={setFilter} onCreated={onCreated} />
          <Divider panel="sidebar" side="left" width={layout.widths.sidebar} onResize={layout.resize} onReset={layout.reset} />
        </div>
      )}
      {page === "git" && active ? <GitPage project={active} onBack={() => { location.hash = ""; }} />
      : page === "canvas" && active ? <Suspense fallback={<main className="canvas" aria-busy><div className="canvas-head"><SkeletonLines n={1} /></div><div className="canvas-body skeleton-fill" /></main>}><CanvasPage project={active} onBack={() => { location.hash = ""; }} /></Suspense>
      : <main className="board-page">
        <div className="toolbar">
          <div className="toolbar-row">
            <TaskComposer key={`task-composer:${active?.id ?? "all"}`} ref={composer} active={active} projects={projects}
              models={models} limits={limits} saveLimits={saveLimits} toggleAutoMerge={toggleAutoMerge} toggleAutoResolve={toggleAutoResolve} toggleReserveChatSlot={toggleReserveChatSlot} toggleAutoUpdateMain={toggleAutoUpdateMain} setUpdateCommand={setUpdateCommand} setCodexModel={setCodexModel} />
            <div className={`board-search ${searchOpen || query ? "open" : ""}`}>
              <button type="button" className="quiet icon-btn search-toggle" aria-label="Search tasks" title="Search tasks"
                onClick={focusSearch}><Search /></button>
              <Search className="search-icon" aria-hidden />
              <input id="board-search" ref={search} className="input" type="search" aria-label="Search tasks"
                placeholder="Search tasks…" value={query} onChange={e => setQuery(e.target.value)} onBlur={() => setSearchOpen(false)} />
            </div>
            <MenuButton label="Filter" icon={<Filter />} align="start" className="filter-menu" badge={[statusFilter, assignment, group].filter(Boolean).length}>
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
              <AttentionToggle count={flagged.length} on={attention} onToggle={() => setAttention(!attention)} />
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
                      resetFilters();
                      setGroup("");
                      setHideEmpty(false);
                      setCollapsed([]);
                      close();
                    }}><span className="icon"><RotateCcw /></span><span className="label">Reset view</span></button>
                  </div>
                  {active && <div className="group">
                    <button onClick={() => { close(); cleanup.open(); }}><span className="icon"><Brush /></span><span className="label">Clean up</span><span className="hint">worktrees and branches</span></button>
                  </div>}
                </>}
              </MenuButton>
            </div>
          </div>
          {cleanup.dialog}
        </div>
        {pickedTasks.length > 1 && <BulkBar tasks={pickedTasks} project={active ?? null} board={boardEl} onMove={(status) => bulkMove(pickedTasks.map(t => t.id), status)}
          onStatus={bulkStatus} onCancel={bulkCancel} onDelete={bulkDelete} onRun={runSteps} onClear={() => setPicked(new Set())} />}
        {filtered && !tasks.length ? <EmptyState icon={<Columns3 />} title="No matching tasks" hint="Change your search or filters, or choose Reset view." /> : attention && !tasks.length ? <EmptyState icon={<Check />} title="No tasks need attention" hint="Turn off Needs attention to see all tasks." /> : tasks.length === 0 ? (
          <EmptyState icon={<Columns3 />} title={active ? `No tasks in ${active.name}` : projects.length === 0 ? "No projects yet" : "No tasks yet"}
            hint={projects.length === 0 ? "Add a project from the sidebar to start tracking work." : "Choose + New task or ask the planner in chat to break down a goal."} />
        ) : <div className="board" ref={mountBoard} onPointerDown={startMarquee}
          onDragStart={e => { if (e.dataTransfer.types.includes("text/task-id")) setDraggingCard(true); }}
          onDragEnd={() => { setDraggingCard(false); setDropTarget(null); }}>
        {marquee && <div className="marquee" aria-hidden style={{ left: marquee.left, top: marquee.top, width: marquee.right - marquee.left, height: marquee.bottom - marquee.top }} />}
        {columns.map(({ col, items, droppable, folded }) => {
          const toggle = () => setCollapsed(prev => prev.includes(col.status)
            ? prev.filter(status => status !== col.status) : [...prev, col.status]);
          const move = (id: string, before: string | null) => {
            const from = parents.get(id);
            if (!from) return;
            if (from.status === col.status) {
              const i = items.findIndex((t) => t.id === id);
              if (before === id || items[i + 1]?.id === before || (before === null && i === items.length - 1)) return;
              return task(id, "move", { before });
            }
            if (col.status === "done") return markDone(from);
            task(id, "move", { status: col.status, before });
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
            <section key={col.status} className={`column ${col.status} ${folded ? "folded" : ""} ${dropTarget?.status === col.status ? "drop" : ""}`}
              onDragOver={droppable ? onDragOver : undefined}
              onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropTarget(null); }}
              onDrop={droppable ? onDrop : undefined}>
              <ColumnHead col={col} folded={folded} count={items.length} dropping={dropTarget?.status === col.status} onToggle={toggle} />
              {!folded && <div className="cards" data-column={col.status}>
                {groupTasks(items, group).map(([key, members]) => (
                  <Fragment key={key}>
                    {group && <h3 className="task-group">
                      {group === "project" ? byId.get(key)?.name ?? (key || "No project") : key || "Unassigned"} ({members.length})
                    </h3>}
                    {(() => { const { roots, children } = nestTasks(members, parents); return roots.map((t) => <Fragment key={t.id}>
                      {line === t.id && <div className="drop-line" aria-hidden />}
                      <Card task={t} parents={parents} nested={children.get(t.id)} selectedId={selectedId} project={!active && projects.length > 1 && t.project_id ? byId.get(t.project_id) : undefined} selected={t.id === selectedId} onSelect={openTask} onReorder={group ? undefined : reorder} line={line}
                        picked={picked.has(t.id)} group={picked.has(t.id) ? [...picked] : undefined} onPick={pick} onExtend={extend} />
                    </Fragment>); })()}
                  </Fragment>
                ))}
                {line === null && <div className="drop-line" aria-hidden />}
              </div>}
            </section>
          );
        })}
        </div>}
      </main>}
      {layout.open && (
        <div className="pane right-pane">
          <Divider panel="right" side="right" width={layout.widths.right} onResize={layout.resize} onReset={layout.reset} />
          <div className="panel-tabs" role="group" aria-label="Right panel">
            <button className={taskVisible ? "on" : "quiet"} aria-pressed={taskVisible} onClick={() => layout.selectTab("detail")}>Task</button>
            <button className={chatVisible ? "on" : "quiet"} aria-pressed={chatVisible} onClick={() => layout.selectTab("chat")}>Project chat</button>
            <button className="quiet" aria-pressed={layout.pinned} onClick={layout.pin}>{layout.pinned ? "Unpin" : "Pin both"}</button>
          </div>
          {taskVisible && (selected
            ? <TaskDetail key={`${selected.id}:${focus?.id === selected.id ? focus.run ?? focus.tab : ""}`} t={selected} focus={focus?.id === selected.id ? focus : undefined} parents={parents} project={selected.project_id ? byId.get(selected.project_id) : undefined} onClose={closeDetail} onOpen={openTask} />
            : <aside className="detail"><p className="hint">Select a task on the board to see its details.</p></aside>)}
          <div className="project-chat" hidden={!chatVisible}>
            <Chat key={active?.id ?? (projects.length === 1 ? projects[0]?.id : undefined)} project={active ?? (projects.length === 1 ? projects[0]! : null)} />
          </div>
        </div>
      )}
      {layout.overlay && (layout.sidebarOpen || layout.open) && (
        <div className="scrim" onClick={layout.dismiss} />
      )}
      {palette && <CommandPalette commands={commands} onClose={() => setPalette(false)} />}
      <Toasts toast={toast} onClose={closeToast} />
      </div>
    </CodexModels.Provider>
  );
}
