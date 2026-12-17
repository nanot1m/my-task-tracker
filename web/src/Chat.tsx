import { Paperclip, Wrench, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type ChatEvent =
  | { type: "user"; id?: string; text: string; files?: string[] }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; input: Record<string, unknown> }
  | { type: "queued"; id: string; text: string; files?: string[] }
  | { type: "unqueued"; id: string }
  | { type: "done" }
  | { type: "error"; text: string };

type Queued = Extract<ChatEvent, { type: "queued" }>;

const toolLabel = (e: Extract<ChatEvent, { type: "tool" }>) => {
  const i = e.input;
  const id = typeof i.id === "string" ? ` ${i.id}` : "";
  const title = typeof i.title === "string" ? `: ${i.title}` : typeof i.question === "string" ? `: ${i.question}` : "";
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

export function Chat({ project }: { project: { id: string; name: string } | null }) {
  const [events, setEvents] = useState<ChatEvent[]>([]);
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<Pending[]>([]);
  const [busy, setBusy] = useState(false);
  const [queue, setQueue] = useState<Queued[]>([]);
  const [drag, setDrag] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  const addFiles = async (list: FileList | File[] | null) => {
    if (!list) return;
    const read = await Promise.all([...list].map(readFile));
    setFiles((f) => [...f, ...read]);
  };

  const base = project ? `/api/projects/${project.id}/chat` : null;

  useEffect(() => {
    setEvents([]);
    setQueue([]);
    setBusy(false);
    if (!base) return;
    fetch(base).then((r) => r.json()).then(setEvents);
    fetch(`${base}/queue`).then((r) => r.json()).then((q: Queued[]) => { setQueue(q); if (q.length) setBusy(true); });
    const es = new EventSource(`${base}/stream`);
    es.onmessage = (m) => {
      const e = JSON.parse(m.data) as ChatEvent;
      if (e.type === "done") setBusy(false);
      else if (e.type === "queued") setQueue((q) => [...q, e]);
      else if (e.type === "unqueued") setQueue((q) => q.filter((x) => x.id !== e.id));
      else {
        if (e.type === "user") { setBusy(true); setQueue((q) => q.filter((x) => x.id !== e.id)); }
        setEvents((prev) => [...prev, e]);
      }
    };
    return () => es.close();
  }, [base]);

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: "smooth" }); }, [events, busy, queue]);

  const send = async () => {
    const text = input.trim();
    if (!base || (!text && files.length === 0)) return;
    setInput("");
    const payload = files.map(({ name, type, data }) => ({ name, type, data }));
    setFiles([]);
    const r = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: text, files: payload }) });
    if (!r.ok) { const err = (await r.json()) as { error: string }; setEvents((p) => [...p, { type: "error", text: err.error }]); }
  };

  const unqueue = (id: string) => fetch(`${base}/queue/${id}`, { method: "DELETE" });

  const reset = async () => {
    if (!base || busy || !confirm(`Start a new chat for ${project!.name}? The board is unaffected.`)) return;
    await fetch(`${base}/reset`, { method: "POST" });
    setEvents([]);
  };

  return (
    <aside className="chat">
      <div className="chat-head">
        <span>Chat{project && <span className="scope"> · {project.name}</span>}</span>
        <button className="quiet" onClick={reset} disabled={!project}>New chat</button>
      </div>
      <div className="chat-log">
        {!project && <div className="hint">Select a project to chat with its planner. Each project keeps its own conversation.</div>}
        {project && events.length === 0 && <div className="hint">Describe a goal and it will be broken into tasks and started. Or ask what is going on.</div>}
        {events.map((e, i) =>
          e.type === "user" ? (
            <div key={e.id ?? i} className="msg user">
              {e.text}
              {e.files && <div className="files">{e.files.map((f) => <span key={f} className="file"><Paperclip /> {f}</span>)}</div>}
            </div>
          )
          : e.type === "text" ? <div key={i} className="msg bot">{e.text}</div>
          : e.type === "tool" ? <div key={i} className="msg tool" title={toolLabel(e)}><Wrench />{toolLabel(e)}</div>
          : e.type === "error" ? <div key={i} className="msg error">{e.text}</div>
          : null,
        )}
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
          <button className="primary" type="submit" disabled={!project || (!input.trim() && files.length === 0)}>Send</button>
        </div>
      </form>
    </aside>
  );
}
