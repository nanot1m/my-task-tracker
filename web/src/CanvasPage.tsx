import { ArrowLeft } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Excalidraw, getSceneVersion } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import type { Project } from "./Sidebar";
import { useTheme } from "./theme";
import { ErrorBanner, SkeletonLines } from "./ui";
import "./CanvasPage.css";

type Elements = Parameters<typeof getSceneVersion>[0];
type AppState = Parameters<NonNullable<React.ComponentProps<typeof Excalidraw>["onChange"]>>[1];
type Files = Parameters<NonNullable<React.ComponentProps<typeof Excalidraw>["onChange"]>>[2];

// Stored shape mirrors Excalidraw's own .excalidraw file format so exports stay compatible.
interface Document { type?: "excalidraw"; version?: number; elements?: Elements; appState?: Partial<AppState>; files?: Files }
type SaveState = "saved" | "dirty" | "saving" | "error";

const SAVE_DELAY = 1000;

export function CanvasPage({ project, onBack }: { project: Project; onBack: () => void }) {
  const [doc, setDoc] = useState<Document | null>(null);
  const [error, setError] = useState("");
  const [save, setSave] = useState<SaveState>("saved");
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  const version = useRef(-1);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const dark = useTheme() === "dark";
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let stop = false;
    setDoc(null);
    setError("");
    fetch(`/api/projects/${project.id}/canvas`).then(async (r) => {
      const body = await r.json().catch(() => ({ error: r.statusText }));
      if (stop) return;
      if (!r.ok) return setError(body.error);
      const d = body.document as Document;
      version.current = getSceneVersion(d.elements ?? []);
      setDoc(d);
    }).catch((e) => { if (!stop) setError(e instanceof Error ? e.message : String(e)); });
    return () => { stop = true; clearTimeout(timer.current); };
  }, [project.id, reload]);

  useEffect(() => {
    const es = new EventSource(`/api/projects/${project.id}/canvas/stream`);
    es.onmessage = (e) => {
      const d = (JSON.parse(e.data) as { document: Document }).document;
      const a = api.current;
      if (!a) return setDoc(d);
      const elements = d.elements ?? [];
      version.current = getSceneVersion(elements);
      a.updateScene({ elements });
    };
    return () => es.close();
  }, [project.id]);

  const flush = async () => {
    const a = api.current;
    if (!a) return;
    const elements = a.getSceneElementsIncludingDeleted();
    const { viewBackgroundColor, gridSize } = a.getAppState();
    const body: Document = { type: "excalidraw", version: 2, elements, appState: { viewBackgroundColor, gridSize }, files: a.getFiles() };
    setSave("saving");
    try {
      const r = await fetch(`/api/projects/${project.id}/canvas`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? r.statusText);
      setSave((s) => (s === "saving" ? "saved" : s));
    } catch {
      setSave("error");
    }
  };

  const onChange = (elements: Elements) => {
    const v = getSceneVersion(elements);
    if (v === version.current) return;
    version.current = v;
    setSave("dirty");
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, SAVE_DELAY);
  };

  useEffect(() => {
    const beforeUnload = (e: BeforeUnloadEvent) => { if (save === "dirty" || save === "saving") e.preventDefault(); };
    addEventListener("beforeunload", beforeUnload);
    return () => removeEventListener("beforeunload", beforeUnload);
  }, [save]);

  return (
    <main className="canvas">
      <div className="canvas-head">
        <button className="quiet" onClick={onBack}><ArrowLeft /> Board</button>
        <h2>{project.name}</h2>
        <span className={`save ${save}`}>
          {save === "saved" ? "Saved" : save === "dirty" ? "Unsaved changes" : save === "saving" ? "Saving…" : "Save failed"}
        </span>
      </div>
      {error && <ErrorBanner onRetry={() => setReload((n) => n + 1)}>{error}</ErrorBanner>}
      {save === "error" && <ErrorBanner onRetry={flush}>Saving the canvas failed. Your changes are kept locally until a retry succeeds.</ErrorBanner>}
      {!doc && !error && <div className="canvas-body skeleton-fill" aria-busy><SkeletonLines n={3} /></div>}
      {doc && (
        <div className="canvas-body">
          <Excalidraw
            excalidrawAPI={(a) => { api.current = a; }}
            initialData={{ elements: doc.elements ?? [], appState: { ...doc.appState, collaborators: new Map() }, files: doc.files }}
            onChange={onChange}
            theme={dark ? "dark" : "light"}
            UIOptions={{ canvasActions: { loadScene: false } }}
          />
        </div>
      )}
    </main>
  );
}
