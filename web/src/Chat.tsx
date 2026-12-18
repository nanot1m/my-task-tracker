import { Paperclip, SquarePen, X } from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useWindow } from "./virtual";
import { AGENT_NAMES, AgentModelPicker, type Agent } from "./AgentModelPicker";
import { BoardAccessPicker, type Access } from "./BoardAccessPicker";
import { ToolActivity, type ToolCall } from "./ToolActivity";
import { Tooltip, useTooltip } from "./ui";

type Planner = { agent: Agent; model: string; access?: string };
const label = ({ agent, model }: Planner) => `${AGENT_NAMES[agent]} · ${model || "Default"}`;

type ChatEvent =
  | { type: "planner"; planner: Planner }
  | { type: "user"; id?: string; text: string; files?: string[] }
  | { type: "text"; text: string; planner?: Planner }
  | { type: "tool"; name: string; input: Record<string, unknown> }
  | { type: "queued"; id: string; text: string; files?: string[] }
  | { type: "unqueued"; id: string }
  | { type: "done" }
  | { type: "error"; text: string };

type Queued = Extract<ChatEvent, { type: "queued" }>;

const toolCall = (e: Extract<ChatEvent, { type: "tool" }>): ToolCall => {
  const i = e.input ?? {};
  const id = typeof i.id === "string" ? i.id : "";
  const title = typeof i.title === "string" ? i.title : typeof i.question === "string" ? i.question : "";
  return { name: e.name, detail: [id, title].filter(Boolean).join(": ") || undefined };
};

type Message = Extract<ChatEvent, { type: "user" | "text" | "tool" | "error" }>;
type Row = Exclude<Message, { type: "tool" }> | { type: "tools"; calls: ToolCall[] };
const isMessage = (e: ChatEvent): e is Message => e.type === "user" || e.type === "text" || e.type === "tool" || e.type === "error";

// Consecutive tool calls fold into one collapsible row so a working planner never shows a column of near-empty lines.
export const groupRows = (events: ChatEvent[]): Row[] => {
  const rows: Row[] = [];
  for (const e of events) {
    if (!isMessage(e)) continue;
    if (e.type !== "tool") { rows.push(e); continue; }
    const last = rows.at(-1);
    if (last?.type === "tools") last.calls.push(toolCall(e));
    else rows.push({ type: "tools", calls: [toolCall(e)] });
  }
  return rows;
};

const Row = memo(function Row({ e, live, measure }: { e: Row; live: boolean; measure: (el: HTMLElement | null) => void }) {
  return e.type === "user" ? (
    <div ref={measure} className="msg user">
      {e.text}
      {e.files && <div className="files">{e.files.map((f) => <span key={f} className="file"><Paperclip /> {f}</span>)}</div>}
    </div>
  )
  : e.type === "text" ? <div ref={measure} className="msg bot"><small className="planner-name">{e.planner ? label(e.planner) : "Claude Code"}</small>{e.text}</div>
  : e.type === "tools" ? <div ref={measure} className="msg tool"><ToolActivity calls={e.calls} live={live} /></div>
  : <div ref={measure} className="msg error">{e.text}</div>;
});

interface Pending { name: string; type: string; data: string; preview?: string }

const readFile = (f: File) => new Promise<Pending>((res, rej) => {
  const r = new FileReader();
  r.onerror = () => rej(r.error);
  r.onload = () => {
    const url = String(r.result);
    res({ name: f.name || "pasted-image.png", type: f.type, data: url.slice(url.indexOf(",") + 1), preview: f.type.startsWith("image/") ? url : undefined });
  };
  r.readAsDataURL(f);
});

function NewChatButton({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  const { shown, handlers } = useTooltip();
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={button} type="button" className="quiet icon-btn" aria-label="New chat" onClick={onClick} disabled={disabled} {...handlers}><SquarePen /></button>
      {shown && <Tooltip anchor={button}>New chat</Tooltip>}
    </>
  );
}

export function Chat({ project }: { project: { id: string; name: string } | null }) {
  const [planner, setPlanner] = useState<Planner>();
  const [models, setModels] = useState<string[]>();
  const [saving, setSaving] = useState(false);
  const [events, setEvents] = useState<ChatEvent[]>([]);
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<Pending[]>([]);
  const [busy, setBusy] = useState(false);
  const [queue, setQueue] = useState<Queued[]>([]);
  const [drag, setDrag] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const lastTop = useRef(0);
  const animating = useRef(false);
  const [unread, setUnread] = useState(false);
  const [snapshot, setSnapshot] = useState(0);
  const [arrival, setArrival] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const messages = useMemo(() => groupRows(events), [events]);
  const win = useWindow(log, log, messages.length, 56);

  const addFiles = async (list: FileList | File[] | null) => {
    if (!list) return;
    const read = await Promise.all([...list].map(readFile));
    setFiles((f) => [...f, ...read]);
  };

  const base = project ? `/api/projects/${project.id}/chat` : null;

  const showError = (error: Error) => setEvents(prev => [...prev, { type: "error", text: error.message }]);
  const choose = async (agent: Planner["agent"], model: string, access?: string) => {
    setSaving(true);
    try {
      const r = await fetch(`${base}/planner`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent, model, access }),
      });
      const result = await r.json();
      if (!r.ok) throw new Error(result.error);
      setPlanner(result);
    } catch (error) { showError(error as Error); }
    finally { setSaving(false); }
  };

  useLayoutEffect(() => {
    following.current = true;
    animating.current = false;
    lastTop.current = 0;
    setUnread(false);
    setEvents([]);
    setQueue([]);
    setBusy(false);
    if (!base) return;
    let closed = false;
    fetch("/api/codex-models").then(r => r.json()).then(data => setModels(Array.isArray(data) ? data : [])).catch(() => setModels([]));
    fetch(`${base}/planner`).then(r => r.json()).then(data => {
      if (closed) return;
      if (data.error) throw new Error(data.error);
      setPlanner(data);
      setBusy(data.busy);
    }).catch(error => { if (!closed) showError(error); });
    fetch(base).then((r) => r.json()).then((history: ChatEvent[]) => {
      if (closed) return;
      setEvents(history);
      setSnapshot((n) => n + 1);
    });
    fetch(`${base}/queue`).then((r) => r.json()).then((q: Queued[]) => {
      if (closed) return;
      setQueue(q);
      if (q.length) setBusy(true);
      setSnapshot((n) => n + 1);
    });
    const es = new EventSource(`${base}/stream`);
    es.onmessage = (m) => {
      const e = JSON.parse(m.data) as ChatEvent;
      if (e.type === "planner") return setPlanner(e.planner);
      if (e.type !== "done" && e.type !== "unqueued") setArrival((n) => n + 1);
      if (e.type === "done") setBusy(false);
      else if (e.type === "queued") setQueue((q) => [...q, e]);
      else if (e.type === "unqueued") setQueue((q) => q.filter((x) => x.id !== e.id));
      else {
        if (e.type === "user") { setBusy(true); setQueue((q) => q.filter((x) => x.id !== e.id)); }
        setEvents((prev) => [...prev, e]);
      }
    };
    return () => { closed = true; es.close(); };
  }, [base]);

  const jump = (behavior: ScrollBehavior) => {
    const el = log.current!;
    following.current = true;
    lastTop.current = el.scrollTop;
    animating.current = behavior === "smooth";
    setUnread(false);
    el.scrollTo({ top: el.scrollHeight, behavior });
    win.update();
  };

  // Rows measured after a render (or reflowed by a resize) move the bottom; keep it pinned while following.
  useLayoutEffect(() => {
    const el = log.current;
    if (!el || !following.current || !el.clientHeight) return;
    if (el.scrollHeight - el.clientHeight - el.scrollTop > 1) el.scrollTo({ top: el.scrollHeight, behavior: animating.current ? "smooth" : "instant" });
  });

  useLayoutEffect(() => {
    if (following.current) jump("instant");
  }, [snapshot]);

  // The pane keeps the chat mounted while hidden, where the log has no height to scroll; re-pin once it is laid out.
  useLayoutEffect(() => {
    const el = log.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => { if (following.current && el.clientHeight) jump("instant"); });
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
  };

  const send = async () => {
    const text = input.trim();
    if (!base || saving || (!text && files.length === 0)) return;
    setInput("");
    const payload = files.map(({ name, type, data }) => ({ name, type, data }));
    setFiles([]);
    const r = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: text, files: payload }) });
    if (!r.ok) { const err = (await r.json()) as { error: string }; setArrival((n) => n + 1); setEvents((p) => [...p, { type: "error", text: err.error }]); }
  };

  const unqueue = (id: string) => fetch(`${base}/queue/${id}`, { method: "DELETE" });

  const reset = async () => {
    if (!base || busy || !confirm(`Start a new chat for ${project!.name}? The board is unaffected.`)) return;
    await fetch(`${base}/reset`, { method: "POST" });
    setEvents([]);
    jump("instant");
  };

  return (
    <aside className="chat">
      <div className="chat-head">
        <span>Chat{project && <span className="scope"> · {project.name}</span>}</span>
        <NewChatButton onClick={reset} disabled={!project || busy || saving} />
        {project && <div className="chat-controls">
          <AgentModelPicker label="Planner agent and model" className="planner-picker" agent={planner?.agent ?? "claude"}
            model={planner?.model ?? ""} codexModels={models ?? []} codexStatus={models ? "error" : "loading"}
            disabled={!planner || busy || saving} onChange={(agent, model) => choose(agent, model)} />
          <BoardAccessPicker value={(planner?.access ?? "default") as Access} disabled={!planner || busy || saving}
            onChange={access => { if (planner) void choose(planner.agent, planner.model, access); }} />
        </div>}
      </div>
      <div className="chat-log" ref={log} onScroll={trackScroll}>
        {!project && <div className="hint">Select a project to chat with its planner. Each project keeps its own conversation.</div>}
        {project && events.length === 0 && <div className="hint">Describe a goal and it will be broken into tasks and started. Or ask what is going on.</div>}
        {win.padTop > 0 && <div className="pad" style={{ height: win.padTop }} />}
        {messages.slice(win.start, win.end).map((e, k) => <Row key={win.start + k} e={e} live={busy && win.start + k === messages.length - 1} measure={win.measure(win.start + k)} />)}
        {win.padBottom > 0 && <div className="pad" style={{ height: win.padBottom }} />}
        {busy && <div key="thinking" className="msg bot thinking" aria-label="Working"><i /><i /><i /></div>}
        {queue.map((q) => (
          <div key={q.id} className="msg user queued">
            {q.text}
            {q.files && <div className="files">{q.files.map((f) => <span key={f} className="file"><Paperclip /> {f}</span>)}</div>}
            <span className="queue-meta">
              <i className="clock" aria-hidden />
              Queued
              <button type="button" className="x" title="Remove from queue" aria-label="Remove from queue" onClick={() => unqueue(q.id)}><X /></button>
            </span>
          </div>
        ))}
      </div>
      {unread && <button className="chat-jump" onClick={() => jump("instant")}>New messages ↓</button>}
      <form
        className={`chat-input ${drag ? "drag" : ""}`}
        onSubmit={(e) => { e.preventDefault(); send(); }}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); addFiles(e.dataTransfer.files); }}
      >
        {files.length > 0 && (
          <div className="pending">
            {files.map((f, i) => (
              <span key={i} className="file">
                {f.preview ? <img src={f.preview} alt="" /> : <Paperclip />} {f.name}
                <button type="button" className="x" aria-label="Remove attachment" onClick={() => setFiles((fs) => fs.filter((_, j) => j !== i))}><X /></button>
              </span>
            ))}
          </div>
        )}
        <div className="row">
          <button type="button" className="quiet attach" title="Attach files" onClick={() => picker.current?.click()}><Paperclip /></button>
          <input ref={picker} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
            onPaste={(e) => { const fs = [...e.clipboardData.files]; if (fs.length) { e.preventDefault(); addFiles(fs); } }}
            placeholder={!project ? "Select a project first" : busy ? "Will be sent when the current run ends" : `What should happen in ${project.name}?`}
            disabled={!project}
            rows={2}
          />
          <button className="primary" type="submit" disabled={!project || saving || (!input.trim() && files.length === 0)}>Send</button>
        </div>
      </form>
    </aside>
  );
}
