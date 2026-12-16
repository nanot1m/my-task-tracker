import { useEffect, useRef, useState } from "react";

type ChatEvent =
  | { type: "user"; text: string; files?: string[] }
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

export function Chat({ project }: { project: string | null }) {
  const [events, setEvents] = useState<ChatEvent[]>([]);
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<Pending[]>([]);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  const addFiles = async (list: FileList | File[] | null) => {
    if (!list) return;
    const read = await Promise.all([...list].map(readFile));
    setFiles((f) => [...f, ...read]);
  };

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
    if ((!text && files.length === 0) || busy) return;
    setInput("");
    const payload = files.map(({ name, type, data }) => ({ name, type, data }));
    setFiles([]);
    setBusy(true);
    const r = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: text, project, files: payload }) });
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
          e.type === "user" ? (
            <div key={i} className="msg user">
              {e.text}
              {e.files && <div className="files">{e.files.map((f) => <span key={f} className="file">📎 {f}</span>)}</div>}
            </div>
          )
          : e.type === "text" ? <div key={i} className="msg bot">{e.text}</div>
          : e.type === "tool" ? <div key={i} className="msg tool">⚙ {toolLabel(e)}</div>
          : e.type === "error" ? <div key={i} className="msg error">{e.text}</div>
          : null,
        )}
        {busy && <div className="msg bot thinking">…</div>}
        <div ref={bottom} />
      </div>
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
                {f.preview ? <img src={f.preview} alt="" /> : "📎"} {f.name}
                <button type="button" className="x" onClick={() => setFiles((fs) => fs.filter((_, j) => j !== i))}>×</button>
              </span>
            ))}
          </div>
        )}
        <div className="row">
          <button type="button" className="quiet attach" title="Attach files" onClick={() => picker.current?.click()} disabled={busy}>📎</button>
          <input ref={picker} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
            onPaste={(e) => { const fs = [...e.clipboardData.files]; if (fs.length) { e.preventDefault(); addFiles(fs); } }}
            placeholder={busy ? "Working…" : project ? `What should happen in ${project}?` : "Tell me what you want done"}
            rows={2}
            disabled={busy}
          />
          <button className="primary" type="submit" disabled={busy || (!input.trim() && files.length === 0)}>Send</button>
        </div>
      </form>
    </aside>
  );
}
