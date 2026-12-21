import { type ReactNode, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Ban, CheckCheck, Ellipsis, Hourglass, LoaderCircle, RotateCcw, ScrollText, Square, Trash2, TriangleAlert, UserMinus, UserPlus, Zap } from "lucide-react";
import { session } from "../api/sessions";
import { post, removeTask, task } from "../api/tasks";
import { Popover } from "../popover";
import type { Task } from "../types";
import { AgentModelPicker } from "../AgentModelPicker";
import { ErrorBanner } from "../ui";
import { deleteTask, markDone } from "./actions";
import { useLaunch } from "./hooks/useLaunch";
import { LaunchControl } from "./LaunchControl";
import { usePending } from "./optimistic";
import { OpenInItems, useEditorChoice, useEditors, useWorktree } from "./OpenIn";
import { latestPr } from "./pr";
import { movingWith, readyToggle } from "./tasks";
import "../dialogs.css";

export function SecondaryActions({ t, menu = false }: { t: Task; menu?: boolean }) {
  const item = (label: string, hint: string, icon: ReactNode) => menu ? <><span className="icon">{icon}</span><span className="label">{label}</span><span className="hint">{hint}</span></> : label;
  const busy = usePending(t.id);
  return <>
    {(t.status === "backlog" || t.status === "todo") && !t.assignee && <button className="quiet" disabled={busy} onClick={() => task(t.id, "claim")}>{item("Take", "assign to me", <UserPlus />)}</button>}
    {(!t.session || t.session.status === "exited") && t.assignee && t.status !== "done" && t.status !== "cancelled" && <button className="quiet" disabled={busy} onClick={() => task(t.id, "unassign", {}, { assignee: null })}>{item("Unassign", "clear assignee", <UserMinus />)}</button>}
    {t.status !== "done" && t.status !== "cancelled" && t.status !== "in_review" && <button className="quiet" disabled={busy} onClick={() => task(t.id, "status", { status: "done" }, { status: "done" })}>{item("Mark done", "without merging PR", <CheckCheck />)}</button>}
    {t.status !== "done" && t.status !== "cancelled" && (
      <button className={menu ? "danger" : "quiet"} disabled={busy} onClick={() => task(t.id, "status", { status: "cancelled" }, { status: "cancelled" })}>{item("Cancel task", "", <Ban />)}</button>
    )}
  </>;
}

export function CardMenu({ t, log, toggleLog }: { t: Task; log: boolean; toggleLog: () => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const live = t.session && t.session.status !== "exited";
  const editors = useEditors(open);
  const [choice, setChoice] = useEditorChoice();
  const { worktree, create } = useWorktree(t.id, open && t.project_id !== null);
  const groups: ReactNode[] = [];
  if (live && t.session!.status === "running") groups.push(<button key="pause" onClick={() => session(t.session!.id, "pause")}><span className="icon"><Hourglass /></span><span className="label">Pause agent</span></button>);
  if (live && t.session!.status === "paused") groups.push(<button key="resume" onClick={() => session(t.session!.id, "resume")}><span className="icon"><Zap /></span><span className="label">Resume agent</span></button>);
  if (live) groups.push(<button key="stop" className="danger" onClick={() => session(t.session!.id, "stop")}><span className="icon"><Square /></span><span className="label">Stop agent</span></button>);
  if (t.session) groups.push(<button key="log" onClick={toggleLog}><span className="icon"><ScrollText /></span><span className="label">{log ? "Hide log" : "Show log"}</span><span className="hint">agent output</span></button>);
  if (t.status === "done" || t.status === "cancelled") groups.push(<button key="reopen" onClick={() => task(t.id, "status", { status: "backlog" }, { status: "backlog" })}><span className="icon"><RotateCcw /></span><span className="label">Reopen</span><span className="hint">back to backlog</span></button>);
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
          {worktree && <div className="group"><OpenInItems path={worktree.path} missing={!worktree.exists} editors={editors} choice={choice} onChoose={setChoice} onCreate={create}
            item={(text, icon, onClick, o = {}) => <button key={text} disabled={o.disabled} title={o.title} onClick={onClick}><span className="icon">{icon}</span><span className="label">{text}</span><span className="hint">{o.hint ?? ""}</span></button>} /></div>}
          {t.status !== "done" && t.status !== "cancelled" && <div className="group"><SecondaryActions t={t} menu /></div>}
          {!live && <div className="group"><button className="danger" onClick={() => deleteTask(t)}><span className="icon"><Trash2 /></span><span className="label">Delete</span><span className="hint">with subtasks</span></button></div>}
        </Popover>
      )}
    </div>
  );
}

export function TaskActions({ t, all, card = false, subtasks = 0, pendingSubtasks = 0, onDeleted }: { t: Task; all: Map<string, Task>; card?: boolean; subtasks?: number; pendingSubtasks?: number; onDeleted?: () => void }) {
  const { agent, model, models, pick, error, setError, launching, launch } = useLaunch(t);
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
  const busy = usePending(t.id);
  const live = s !== null && s.status !== "exited";
  const waitingOnChildren = pendingSubtasks > 0 && (t.status === "backlog" || t.status === "todo");
  const toggle = live ? null : readyToggle(t, movingWith(t, all));
  const reviewWithPr = t.status === "in_review" && Boolean(canMerge);
  const showRun = !live && !t.waiting && !waitingOnChildren && t.status !== "cancelled" && (t.status === "done" ? Boolean(pr?.conflicts) : !(card && reviewWithPr));
  const [deleting, setDeleting] = useState(false);
  const row: ReactNode[] = [];
  if (live && !card && s.status === "running") row.push(<button key="pause" onClick={() => session(s.id, "pause")}>Pause</button>);
  if (live && !card && s.status === "paused") row.push(<button key="resume" onClick={() => session(s.id, "resume")}>Resume</button>);
  if (live) row.push(<button key="stop" className="danger" onClick={() => session(s.id, "stop")}><Square /> Stop</button>);
  if (showRun && t.status !== "done" && s?.exit_reason === "lost") row.push(<button key="resume-lost" disabled={launching} title="Continue the previous session in its worktree" onClick={() => launch("resume")}>Resume</button>);
  if (showRun) row.push(<LaunchControl key="launch" label={t.status === "done" ? "Resolve conflicts" : "Run"} agent={agent} model={model} models={models} launching={launching}
    onLaunch={() => launch(t.status === "done" ? "resolve" : "launch")} onChange={pick} />);
  if (toggle && waitingOnChildren) row.push(<AgentModelPicker key="agent" label="Goal agent and model" agent={agent} model={model} codexModels={models} onChange={pick}
    footer={<button type="button" className="quiet" onClick={() => pick(agent, model, true)}>Set for all subtasks</button>} />);
  if (toggle) row.push(<button key="move" className="move" title={toggle.title} disabled={busy} aria-busy={busy || undefined} onClick={() => task(t.id, "status", { status: toggle.status }, { status: toggle.status })}>
    {busy ? <LoaderCircle className="spin" /> : toggle.status === "todo" ? <ArrowRight /> : <ArrowLeft />} {toggle.label}
  </button>);
  if (t.status === "in_review" && canMerge && pr.conflicts && !live && t.conflict_resolution !== "resolving") row.push(<button key="retry" disabled={launching || merging} title="Queue an automatic resolve attempt now, even though master has not moved since the last one" onClick={() => launch("retry-resolve")}>Retry resolve now</button>);
  if (t.status === "in_review" && canMerge) row.push(<button key="merge" className="primary" disabled={merging} onClick={merge}>{merging ? "Merging…" : "Merge PR"}</button>);
  if (t.status === "in_review") row.push(<button key="done" disabled={merging || busy} aria-busy={busy || undefined} title={pr && pr.pr?.state !== "merged" ? "Finishes the task without merging the PR" : undefined} onClick={() => markDone(t)}>{busy && <LoaderCircle className="spin" />}Done</button>);
  if (canMerge && pr.conflicts && (live || t.status !== "done") && t.status !== "cancelled") row.push(<button key="resolve" disabled={live || launching || merging} onClick={() => launch("resolve")}>Resolve conflicts</button>);
  if (!card) {
    row.push(<SecondaryActions key="secondary" t={t} />);
    if (t.status === "done" || t.status === "cancelled") row.push(<button key="reopen" className="quiet" disabled={busy} onClick={() => task(t.id, "status", { status: "backlog" }, { status: "backlog" })}>Reopen</button>);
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

export function DeleteDialog({ t, subtasks, onClose, onDeleted }: { t: Task; subtasks: number; onClose: () => void; onDeleted: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await removeTask(t.id);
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
