import { Paperclip, X } from "lucide-react";
import { useRef, useState } from "react";
import { useDraft } from "../persist";
import { FormatHint } from "../board/TaskChat";
import type { Attachment } from "./useChatStream";
import "./attachments.css";
import "./Composer.css";

interface Pending extends Attachment { preview?: string }

const readFile = (f: File) => new Promise<Pending>((res, rej) => {
  const r = new FileReader();
  r.onerror = () => rej(r.error);
  r.onload = () => {
    const url = String(r.result);
    res({ name: f.name || "pasted-image.png", type: f.type, data: url.slice(url.indexOf(",") + 1), preview: f.type.startsWith("image/") ? url : undefined });
  };
  r.readAsDataURL(f);
});

interface Props {
  project: { id: string; name: string } | null;
  busy: boolean;
  saving: boolean;
  onSend: (text: string, files: Attachment[]) => Promise<void>;
}

export function Composer({ project, busy, saving, onSend }: Props) {
  const [input, setInput, clearDraft] = useDraft(`chat:${project?.id ?? ""}`);
  const [files, setFiles] = useState<Pending[]>([]);
  const [drag, setDrag] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const addFiles = async (list: FileList | File[] | null) => {
    if (!list) return;
    const read = await Promise.all([...list].map(readFile));
    setFiles((f) => [...f, ...read]);
  };

  const send = () => {
    const text = input.trim();
    if (!project || saving || (!text && files.length === 0)) return;
    clearDraft();
    const payload = files.map(({ name, type, data }) => ({ name, type, data }));
    setFiles([]);
    void onSend(text, payload);
  };

  return (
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
      {project && <FormatHint />}
    </form>
  );
}
