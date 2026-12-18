import { useEffect, useRef, useState } from "react";
import type { Project } from "./Sidebar";
import "./ModelPicker.css";

export function useModels() {
  const [ids, setIds] = useState<string[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    if (status !== "loading") return;
    const controller = new AbortController();
    fetch("/api/codex-models", { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!Array.isArray(data) || !data.every(id => typeof id === "string")) throw new Error();
      setIds(data);
      setStatus("ready");
    }).catch(() => { if (!controller.signal.aborted) setStatus("error"); });
    return () => controller.abort();
  }, [status]);
  return { ids, status, retry: () => setStatus("loading") };
}

export function ModelPicker({ project, models, save }: {
  project: Project;
  models: ReturnType<typeof useModels>;
  save: (project: Project, model: string) => Promise<void>;
}) {
  const current = project.codex_model ?? "";
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const select = useRef<HTMLSelectElement>(null);

  const restoreFocus = useRef(false);
  useEffect(() => {
    if (restoreFocus.current && !saving && draft === null) {
      select.current?.focus();
      restoreFocus.current = false;
    }
  }, [draft, saving]);

  function close() {
    restoreFocus.current = true;
    setDraft(null);
    setError("");
  }

  async function commit(value: string) {
    if (saving) return;
    restoreFocus.current = draft === null;
    setSaving(true);
    setError("");
    try {
      await save(project, value.trim());
      if (draft !== null) close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Try again.");
    } finally {
      setSaving(false);
    }
  }

  return <div className="model-picker">
    {draft === null ? <label>
      Codex model
      <select className="input" ref={select} disabled={saving} value={`model:${current}`}
        title={current || "Use TT_CODEX_MODEL or the Codex CLI default"}
        onChange={e => {
          if (e.target.value === "custom") {
            setError("");
            setDraft(current);
          } else void commit(e.target.value.slice("model:".length));
        }}>
        <option value="model:">Default</option>
        {current && !models.ids.includes(current) && <option value={`model:${current}`}>{current}</option>}
        {models.ids.map(id => <option key={id} value={`model:${id}`}>{id}</option>)}
        <option value="custom">Custom…</option>
      </select>
    </label> : <div className="model-edit" onKeyDown={e => {
      if (e.nativeEvent.isComposing || !["Enter", "Escape"].includes(e.key)) return;
      e.stopPropagation();
      if (e.key === "Enter" && e.target instanceof HTMLButtonElement) return;
      e.preventDefault();
      if (saving) return;
      if (e.key === "Escape") close();
      else if (draft.trim()) void commit(draft);
    }}>
      <input className="input" autoFocus aria-label="Custom Codex model ID" placeholder="Codex model ID"
        value={draft} readOnly={saving} onFocus={e => e.target.select()} onChange={e => setDraft(e.target.value)} />
      <button type="button" disabled={saving || !draft.trim()} onClick={() => commit(draft)}>Save</button>
      <button type="button" disabled={saving} onClick={close}>Cancel</button>
    </div>}
    {saving ? <span role="status">Saving…</span> : error ? <span role="alert">Could not save model. {error}</span>
      : models.status === "loading" ? <span role="status">Loading models…</span>
      : models.status === "error" && <span role="alert">Could not load models. <button type="button" onClick={models.retry}>Retry</button></span>}
  </div>;
}
