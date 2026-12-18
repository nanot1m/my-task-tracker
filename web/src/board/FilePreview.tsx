import { useEffect, useRef, useState } from "react";
import { Download, X } from "lucide-react";
import { artifactFileUrl } from "../api/tasks";
import { tokenize } from "../highlight";
import { SkeletonLines } from "../ui";
import { fileName, previewMode } from "./artifacts";
import { Markdown } from "../markdown/Markdown";

const MAX_INLINE = 1 << 20;

function Code({ text }: { text: string }) {
  return <pre className="code-preview"><code>{tokenize(text).map((t, i) => t.type === "plain" ? t.text : <span key={i} className={`tok-${t.type}`}>{t.text}</span>)}</code></pre>;
}

export function FilePreview({ taskId, path, onClose }: { taskId: string; path: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const mode = previewMode(path);
  const src = artifactFileUrl(taskId, path);
  const [text, setText] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (mode !== "markdown" && mode !== "code") return;
    let stop = false;
    fetch(src).then(async (r) => {
      if (!r.ok) throw new Error((await r.json().catch(() => ({})) as { error?: string }).error ?? r.statusText);
      if (Number(r.headers.get("content-length")) > MAX_INLINE) throw new Error("too large to preview");
      return r.text();
    }).then((t) => { if (!stop) setText(t); }, (e: Error) => { if (!stop) setError(e.message); });
    return () => { stop = true; };
  }, [src, mode]);
  const name = fileName(path);
  return (
    <dialog className="file-preview" ref={dialog} onClose={onClose} aria-label={`Preview of ${name}`}>
      <header>
        <strong title={path}>{name}</strong>
        <a className="btn" href={artifactFileUrl(taskId, path, true)} download={name}><Download /> Download</a>
        <button type="button" className="quiet" onClick={() => dialog.current?.close()} aria-label="Close preview"><X /></button>
      </header>
      <div className={`file-body ${mode}`}>
        {error ? <p role="alert">{error}. <a href={artifactFileUrl(taskId, path, true)} download={name}>Download instead</a></p>
          : mode === "image" ? <img src={src} alt={name} onError={() => setError("Could not load the image")} />
          : mode === "download" ? <p>No inline preview for this file type.</p>
          : text === undefined ? <SkeletonLines n={6} />
          : mode === "markdown" ? <Markdown text={text} /> : <Code text={text} />}
      </div>
    </dialog>
  );
}
