import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { readPersisted, writePersisted } from "../persist";
import { useWindow } from "../virtual";
import { groupRows, MessageBubble, QueuedBubble, Thinking } from "./MessageBubble";
import type { ChatEvent, Queued } from "./useChatStream";
import "./MessageList.css";

export interface MessageListHandle { jump: (behavior: ScrollBehavior) => void }
type Saved = { bottom: true } | { bottom: false; top: number };
const scrollKey = (channel: string | null) => `tt.chat-scroll.${channel ?? ""}`;

interface Props {
  ref?: Ref<MessageListHandle>;
  channel: string | null;
  events: ChatEvent[];
  queue: Queued[];
  busy: boolean;
  snapshot: number;
  arrival: number;
  onUnqueue: (id: string) => void;
}

export function MessageList({ ref, channel, events, queue, busy, snapshot, arrival, onUnqueue }: Props) {
  const log = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const lastTop = useRef(0);
  const animating = useRef(false);
  // A scroll position saved before a reload is applied once history arrives, instead of jumping to the bottom.
  const restoreTop = useRef<number | null>(null);
  const [unread, setUnread] = useState(false);
  const messages = useMemo(() => groupRows(events), [events]);
  const win = useWindow(log, log, messages.length, 56);

  useLayoutEffect(() => {
    const saved = channel ? readPersisted<Saved>(scrollKey(channel), { bottom: true }, "session") : { bottom: true as const };
    following.current = saved.bottom;
    restoreTop.current = saved.bottom ? null : saved.top;
    animating.current = false;
    lastTop.current = 0;
    setUnread(false);
  }, [channel]);
  const restore = () => {
    const el = log.current;
    if (!el || restoreTop.current === null || !el.clientHeight) return;
    el.scrollTo({ top: restoreTop.current, behavior: "instant" });
    lastTop.current = restoreTop.current;
    restoreTop.current = null;
    win.update();
  };

  const jump = (behavior: ScrollBehavior) => {
    const el = log.current!;
    following.current = true;
    lastTop.current = el.scrollTop;
    animating.current = behavior === "smooth";
    setUnread(false);
    el.scrollTo({ top: el.scrollHeight, behavior });
    win.update();
  };
  useImperativeHandle(ref, () => ({ jump }));

  // Rows measured after a render (or reflowed by a resize) move the bottom; keep it pinned while following.
  useLayoutEffect(() => {
    const el = log.current;
    if (!el || !following.current || !el.clientHeight) return;
    if (el.scrollHeight - el.clientHeight - el.scrollTop > 1) el.scrollTo({ top: el.scrollHeight, behavior: animating.current ? "smooth" : "instant" });
  });

  useLayoutEffect(() => {
    if (following.current) jump("instant");
    else restore();
  }, [snapshot]);

  // The pane keeps the chat mounted while hidden, where the log has no height to scroll; re-pin once it is laid out.
  useLayoutEffect(() => {
    const el = log.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => { if (following.current && el.clientHeight) jump("instant"); else restore(); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!arrival) return;
    if (following.current) jump("smooth");
    else setUnread(true);
  }, [arrival]);

  const trackScroll = () => {
    const el = log.current!;
    const nearBottom = el.scrollHeight - el.clientHeight - el.scrollTop <= 64;
    // Intermediate animation frames can still be far from the bottom.
    if (nearBottom || el.scrollTop < lastTop.current) animating.current = false;
    lastTop.current = el.scrollTop;
    following.current = nearBottom || animating.current;
    if (nearBottom) setUnread(false);
    if (channel) writePersisted(scrollKey(channel), following.current ? { bottom: true } : { bottom: false, top: el.scrollTop }, "session");
  };

  return (
    <>
      <div className="chat-log" ref={log} onScroll={trackScroll}>
        {!channel && <div className="hint">Select a project to chat with its planner. Each project keeps its own conversation.</div>}
        {channel && events.length === 0 && <div className="hint">Describe a goal and it will be broken into tasks and started. Or ask what is going on.</div>}
        {win.padTop > 0 && <div className="pad" style={{ height: win.padTop }} />}
        {messages.slice(win.start, win.end).map((e, k) => <MessageBubble key={win.start + k} id={`${channel}:${win.start + k}`} e={e} live={busy && win.start + k === messages.length - 1} measure={win.measure(win.start + k)} />)}
        {win.padBottom > 0 && <div className="pad" style={{ height: win.padBottom }} />}
        {busy && <Thinking key="thinking" />}
        {queue.map((q) => <QueuedBubble key={q.id} q={q} onRemove={onUnqueue} />)}
      </div>
      {unread && <button className="chat-jump" onClick={() => jump("instant")}>New messages ↓</button>}
    </>
  );
}
