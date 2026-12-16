import { useEffect, useRef, useState } from "react";

type ChatEvent =
  | { type: "user"; text: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; input: Record<string, unknown> }
  | { type: "done" }
  | { type: "error"; text: string };

const toolLabel = (e: Extract<ChatEvent, { type: "tool" }>) => {
  const i = e.input;
  const id = typeof i.id === "string" ? ` ${i.id}` : "";
  const title = typeof i.title === "string" ? `: ${i.title}` : "";
  return `${e.name}${id}${title}`;
};

export function Chat({ project }: { project: string | null }) {
  const [events, setEvents] = useState<ChatEvent[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch("/api/chat").then((r) => r.json()).then(setEvents);
    const es = new EventSource("/api/chat/stream");
    es.onmessage = (m) => {
      const e = JSON.parse(m.data) as ChatEvent;
      if (e.type === "done") setBusy(false);
      else setEvents((prev) => [...prev, e]);
    };
    return () => es.close();
  }, []);

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: "smooth" }); }, [events, busy]);

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    setInput("");
    setBusy(true);
    const r = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: text, project }) });
    if (!r.ok) { const err = (await r.json()) as { error: string }; setBusy(false); setEvents((p) => [...p, { type: "error", text: err.error }]); }
  };

  const reset = async () => {
    if (busy || !confirm("Start a new chat? The board is unaffected.")) return;
    await fetch("/api/chat/reset", { method: "POST" });
    setEvents([]);
  };

  return (
    <aside className="chat">
      <div className="chat-head">
        <span>Chat{project && <span className="scope"> · {project}</span>}</span>
        <button className="quiet" onClick={reset}>New chat</button>
      </div>
      <div className="chat-log">
        {events.length === 0 && <div className="hint">Describe a goal and it will be broken into tasks and started. Or ask what is going on.</div>}
        {events.map((e, i) =>
          e.type === "user" ? <div key={i} className="msg user">{e.text}</div>
          : e.type === "text" ? <div key={i} className="msg bot">{e.text}</div>
          : e.type === "tool" ? <div key={i} className="msg tool">⚙ {toolLabel(e)}</div>
          : e.type === "error" ? <div key={i} className="msg error">{e.text}</div>
          : null,
        )}
        {busy && <div className="msg bot thinking">…</div>}
        <div ref={bottom} />
      </div>
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
          placeholder={busy ? "Working…" : project ? `What should happen in ${project}?` : "Tell me what you want done"}
          rows={2}
          disabled={busy}
        />
        <button className="primary" type="submit" disabled={busy || !input.trim()}>Send</button>
      </form>
    </aside>
  );
}
