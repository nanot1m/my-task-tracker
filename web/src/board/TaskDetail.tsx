import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { ArrowUpRight, GitPullRequest, Hourglass, X } from "lucide-react";
import { AGENT_NAMES } from "../AgentModelPicker";
import { outcome } from "../activity";
import { fetchTaskChanges } from "../api/git";
import { fetchActivity, removeQueued, task, type Activity } from "../api/tasks";
import { ChildProgress, childReason, waitingOn } from "../ChildProgress";
import { actorName, ago } from "../format";
import { usePersistedState } from "../persist";
import type { Project } from "../Sidebar";
import type { Changes, DetailFocus, Run, Task } from "../types";
import { SkeletonLines } from "../ui";
import { useWindow } from "../virtual";
import { TaskActions } from "./CardActions";
import { Actor, TaskLink } from "./CardMeta";
import { CardTitle } from "./CardTitle";
import { COLUMNS } from "./Column";
import { Log } from "./Log";
import { conflictLabel, latestPr, prNumber } from "./pr";
import { AutoMergeToggle, PickupBadge, PrStatusChip, QueuedBadge } from "./StatusChips";
import { FollowUp, PollView, Question } from "./TaskChat";
import { orderChildren, siblingsOf } from "./tasks";
import "../detail.css";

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

export function TaskDetail({ t, parents, project, focus, onClose, onOpen }: { t: Task; parents: Map<string, Task>; project?: Project; focus?: DetailFocus; onClose: () => void; onOpen: (id: string) => void }) {
  const parent = t.parent_id ? parents.get(t.parent_id) : null;
  const s = t.session;
  const live = s !== null && s.status !== "exited";
  const children = [...parents.values()].filter((c) => c.parent_id === t.id);
  const col = COLUMNS.find((c) => c.status === t.status);
  const [tab, select] = usePersistedState<string>(`tt.detail-tab.${t.id}`, "Activity", "session");
  useLayoutEffect(() => { if (focus?.tab) select(focus.tab); }, []);
  const [activity, setActivity] = useState<Activity>();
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
        const response = await (tab === "Changes" ? fetchTaskChanges(t.id) : fetchActivity(t.id));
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
        <h2><CardTitle title={t.title} /></h2>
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
            {item.role === "queued" && item.id && <button type="button" className="x" title="Remove from queue" aria-label="Remove from queue"
              onClick={() => { setActivity((a) => a && { ...a, items: a.items.filter((it) => it.id !== item.id) }); void removeQueued(t.id, item.id!); }}><X /></button>}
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
