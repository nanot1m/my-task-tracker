import { useEffect, useRef, useState } from "react";
import { ChartColumn, CircleHelp, MessageCircle } from "lucide-react";
import { fetchConversation, pollAction, post, removeQueued, task, type PollResponse } from "../api/tasks";
import { actorName, ago } from "../format";
import { useDraft } from "../persist";
import type { ConversationItem, Poll, Task } from "../types";
import { ToolActivity, splitToolText, type ToolCall } from "../ToolActivity";
import { EmptyState, SkeletonLines } from "../ui";
import { QueuedMessage } from "../QueuedMessage";
import { Markdown } from "../markdown/Markdown";
import "../detail.css";

export const groupConversation = (items: ConversationItem[]) => {
  const rows: (ConversationItem | { calls: ToolCall[] })[] = [];
  for (const it of items) {
    if (it.role !== "tool") { rows.push(it); continue; }
    const last = rows.at(-1);
    if (last && "calls" in last) last.calls.push(splitToolText(it.text));
    else rows.push({ calls: [splitToolText(it.text)] });
  }
  return rows;
};

export function TaskChat({ id, live }: { id: string; live: boolean }) {
  const [items, setItems] = useState<ConversationItem[] | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      const r = await fetchConversation(id);
      if (r.ok && !stop) setItems(await r.json());
    };
    tick();
    const h = setInterval(tick, live ? 2000 : 5000);
    return () => { stop = true; clearInterval(h); };
  }, [id, live]);
  const unqueue = async (mid: string) => {
    setItems((list) => list && list.filter((it) => it.id !== mid));
    await removeQueued(id, mid);
    const r = await fetchConversation(id);
    if (r.ok) setItems(await r.json());
  };
  useEffect(() => { bottom.current?.scrollIntoView({ block: "nearest" }); }, [items?.length]);
  return (
    <div className="task-chat">
      <div className="task-chat-log">
        {items === null ? <SkeletonLines n={3} />
          : items.length === 0 ? <EmptyState compact icon={<MessageCircle />} title="No activity yet" hint="A message here starts an agent on this task." />
          : groupConversation(items).map((it, i, rows) => "calls" in it
            ? <div key={i} className="tc tool"><ToolActivity id={`${id}:${i}`} calls={it.calls} live={live && i === rows.length - 1} /></div>
            : it.poll
            ? <div key={i} className="tc agent has-poll"><PollView poll={it.poll} /></div>
            : it.role === "queued" && it.id
            ? <QueuedMessage key={it.id} className="tc" onRemove={() => unqueue(it.id!)}>
                <span className="who">{it.kind === "next_in_line" ? "Waiting for a slot, next in line" : "Queued"}</span>
                <Markdown text={it.text} />
              </QueuedMessage>
            : <div key={i} className={`tc ${it.role}`} title={it.at || undefined}>
                {(it.role === "user" || it.role === "agent" || it.role === "queued") && <span className="who">{it.role === "queued" ? it.kind === "next_in_line" ? "Waiting for a slot, next in line" : "Queued" : actorName(it.actor)}{it.at && <span className="at"> · {ago(it.at)}</span>}</span>}
                {it.role === "system" ? it.text : <Markdown text={it.text} />}
              </div>)}
        <div ref={bottom} />
      </div>
      <FollowUp id={id} live={live} />
    </div>
  );
}

export const FormatHint = () => <small className="format-hint">Enter to send · Shift+Enter for a new line · Markdown supported</small>;

export function FollowUp({ id, live }: { id: string; live: boolean }) {
  const [text, setText, clearDraft] = useDraft(`task:${id}`);
  const [sending, setSending] = useState(false);
  const send = async () => {
    const m = text.trim();
    if (!m || sending) return;
    setSending(true);
    const err = await post(`/api/tasks/${id}/message`, { message: m });
    setSending(false);
    if (err) return alert(err);
    clearDraft();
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
        <FormatHint />
      </form>
  );
}

export function PollView({ poll: initial }: { poll: Poll }) {
  const [poll, setPoll] = useState(initial);
  useEffect(() => setPoll(initial), [initial]);
  const [me, setMe] = useState<number[]>([]);
  const open = poll.status === "open";
  const counts = poll.options.map((_, i) => poll.votes.filter((v) => v.option === i).length);
  const total = poll.votes.length;
  const voters = new Set(poll.votes.map((v) => v.voter)).size;
  const act = async (path: string, body: object) => {
    const r = await pollAction(poll.id, path, body);
    const d = (await r.json().catch(() => ({}))) as PollResponse;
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

export function Question({ t }: { t: Task }) {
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
