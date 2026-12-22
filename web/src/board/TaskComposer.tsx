import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { AGENT_NAMES, type Agent } from "../AgentModelPicker";
import { createTask } from "../api/tasks";
import { ModelPicker, useModels } from "../ModelPicker";
import { PathField, usePathInspection } from "../PathField";
import { usePersistedState } from "../persist";
import type { Project } from "../Sidebar";
import type { Limits } from "../types";
import { useProjectAgent } from "./hooks/useLaunch";
import { JiraConnect } from "./JiraConnect";
import "../dialogs.css";

function LimitInput({ label, title, value, onSave }: { label: string; title: string; value: number; onSave: (n: number) => Promise<void> }) {
  const [draft, setDraft] = useState(String(value));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setDraft(String(value)), [value]);
  const commit = async () => {
    const n = Number(draft);
    if (n === value) return setError(null);
    try { await onSave(n); setError(null); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  return <label className="limit" title={title}>
    {label} <input className="input" type="number" min={1} max={20} step={1} value={draft} aria-invalid={error ? true : undefined}
      onChange={e => setDraft(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void commit(); } }} />
    {error && <small role="alert">{error}</small>}
  </label>;
}

export interface ComposerHandle { open: () => void }

export function TaskComposer({ ref, active, projects, models, limits, saveLimits, toggleAutoMerge, toggleAutoResolve, toggleReserveChatSlot, toggleAutoUpdateMain, setUpdateCommand, setCodexModel, setPath }: {
  ref?: Ref<ComposerHandle>;
  active?: Project;
  projects: Project[];
  models: ReturnType<typeof useModels>;
  limits: Limits | null;
  saveLimits: (patch: Partial<Limits>) => Promise<void>;
  toggleAutoMerge: (project: Project, enabled: boolean) => Promise<void>;
  toggleAutoResolve: (project: Project, enabled: boolean) => Promise<void>;
  toggleReserveChatSlot: (project: Project, enabled: boolean) => Promise<void>;
  toggleAutoUpdateMain: (project: Project, enabled: boolean) => Promise<void>;
  setUpdateCommand: (project: Project, command: string) => Promise<void>;
  setCodexModel: (project: Project, model: string) => Promise<void>;
  setPath: (project: Project, path: string) => Promise<void>;
}) {
  const [destination, setDestination] = useState("");
  const project = active ?? (projects.length === 1 ? projects[0] : projects.find(p => p.id === destination));
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const [draft, setDraft, clearDraft] = usePersistedState(`tt.draft.new:${project?.id ?? ""}`, { title: "", description: "" });
  const [agent, pickAgent] = useProjectAgent(project?.id);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const open = () => {
    if (dialog.current?.open) return;
    dialog.current?.showModal();
    title.current?.focus();
  };
  useImperativeHandle(ref, () => ({ open }));

  return <>
    <button className="primary" onClick={open}><Plus /> New task</button>
    <dialog className="composer" ref={dialog} aria-labelledby="composer-heading"
      onCancel={e => { if (saving) e.preventDefault(); }}
      onClose={() => setError(null)}>
      <form onKeyDown={e => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.currentTarget.requestSubmit();
        }
      }} onSubmit={async e => {
        e.preventDefault();
        if (saving) return;
        const name = draft.title.trim();
        if (!name) return setError("Enter a title.");
        setSaving(true);
        const err = await createTask({ project: project?.id, title: name, description: draft.description.trim(), status: ready ? "todo" : "backlog" });
        setSaving(false);
        if (err) return setError(err);
        clearDraft();
        dialog.current?.close();
      }}>
        <strong id="composer-heading">New task{active && ` in ${active.name}`}</strong>
        {!active && projects.length > 0 && <select className="input" aria-label="Project" required disabled={saving}
          value={project?.id ?? ""} onChange={e => setDestination(e.target.value)}>
          <option value="" disabled>Select a project</option>
          {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>}
        <input className="input" ref={title} name="title" placeholder="Task title" aria-label="Task title" required disabled={saving}
          value={draft.title} onChange={e => setDraft(d => ({ ...d, title: e.target.value }))} />
        <textarea className="input" name="description" placeholder="Description (optional)" aria-label="Description" disabled={saving}
          value={draft.description} onChange={e => setDraft(d => ({ ...d, description: e.target.value }))} />
        <label className="ready-toggle" title="Todo cards without a person assigned start an agent automatically when a slot is free">
          <input type="checkbox" checked={ready} disabled={saving} onChange={e => setReady(e.target.checked)} /> Ready for pickup
          <small>{ready ? "Goes to Todo; an agent starts when a slot is free" : "Goes to Backlog; nothing starts until you move it to Todo"}</small>
        </label>
        <small>{project ? "Project defaults" : "Defaults"} · Changes save immediately</small>
        <div className="composer-options">
          <label>Agent <select disabled={!project && projects.length > 0} className="input" value={agent} onChange={e => pickAgent(e.target.value as Agent)}>
            {Object.entries(AGENT_NAMES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          {project && (
            <label className="auto-merge" title="Default for new tasks: squash-merge their PR as soon as checks pass and there are no conflicts, without waiting for a review">
              <input type="checkbox" checked={project.auto_merge} onChange={(e) => toggleAutoMerge(project, e.target.checked).catch(() => alert("Could not save auto-merge"))} /> Auto-merge
              <span className={`badge auto-merge-state ${project.auto_merge ? "ok" : ""}`} aria-live="polite">{project.auto_merge ? "On" : "Off"}</span>
            </label>
          )}
          {project && (
            <label className="auto-merge" title="When a PR in review conflicts with master, start a conflict-resolution agent ahead of other work (at most 2 attempts per master commit)">
              <input type="checkbox" checked={project.auto_resolve} onChange={(e) => toggleAutoResolve(project, e.target.checked).catch(() => alert("Could not save auto-resolve"))} /> Auto-resolve conflicts
              <span className={`badge auto-merge-state ${project.auto_resolve ? "ok" : ""}`} aria-live="polite">{project.auto_resolve ? "On" : "Off"}</span>
            </label>
          )}
          {project && (
            <label className="auto-merge" title="Keep one agent slot free for human chat messages; automatic pickups and scheduled work use one slot fewer">
              <input type="checkbox" checked={project.reserve_chat_slot} onChange={(e) => toggleReserveChatSlot(project, e.target.checked).catch(() => alert("Could not save reserve slot"))} /> Reserve one slot for chat
              <span className={`badge auto-merge-state ${project.reserve_chat_slot ? "ok" : ""}`} aria-live="polite">{project.reserve_chat_slot ? "On" : "Off"}</span>
            </label>
          )}
          {project && (
            <label className="auto-merge" title="After a task's PR merges, fetch origin and fast-forward master in the project checkout; skipped when master is not checked out, the tree is dirty or the branch has diverged">
              <input type="checkbox" checked={project.auto_update_main} onChange={(e) => toggleAutoUpdateMain(project, e.target.checked).catch(() => alert("Could not save auto-update"))} /> Auto-update main after merge
              <span className={`badge auto-merge-state ${project.auto_update_main ? "ok" : ""}`} aria-live="polite">{project.auto_update_main ? "On" : "Off"}</span>
            </label>
          )}
          {project && <UpdateCommandInput key={`cmd-${project.id}`} project={project} save={setUpdateCommand} />}
          {project && <ProjectPathInput key={`path-${project.id}`} project={project} save={setPath} />}
          {project && <JiraConnect key={`jira-${project.id}`} project={project} />}
          {!active && projects.length > 1 && project &&
            <ModelPicker key={project.id} project={project} models={models} save={setCodexModel} />}
        </div>
        {limits && <div className="composer-options limits">
          <small>All projects · 1..20 · Lowering a cap never stops running agents</small>
          <LimitInput label="Max parallel agents" title="How many agent sessions may run at once across all projects" value={limits.max_sessions} onSave={n => saveLimits({ max_sessions: n })} />
          <LimitInput label="Max parallel agents per parent task" title="How many sessions may run at once under one root task" value={limits.max_per_goal} onSave={n => saveLimits({ max_per_goal: n })} />
          <LimitInput label="Max parallel conflict resolvers" title="Reserved pool for conflict-resolution sessions; they neither count against nor use the caps above" value={limits.max_resolvers} onSave={n => saveLimits({ max_resolvers: n })} />
        </div>}
        {error && <div role="alert">{error}</div>}
        <div className="composer-options">
          <small>⌘/Ctrl + Enter · {ready ? "Agent picks it up" : "No agent starts"}</small>
          <button type="button" disabled={saving} onClick={() => dialog.current?.close()}>Cancel</button>
          <button className="primary" disabled={saving}>{saving ? "Creating…" : "Create task"}</button>
        </div>
      </form>
    </dialog>
  </>;
}

function UpdateCommandInput({ project, save }: { project: Project; save: (p: Project, command: string) => Promise<void> }) {
  const [value, setValue] = useState(project.update_command ?? "");
  const [error, setError] = useState("");
  const commit = () => save(project, value).then(() => setError(""), (e: Error) => setError(e.message));
  return (
    <label className="update-command" title="Shell command run in the project checkout after master is fast-forwarded, e.g. npm ci && npm run build; output shows on the Git page">
      After update, run
      <input className="input" value={value} placeholder="npm ci && npm run build" aria-label="Command to run after master is updated" disabled={!project.auto_update_main}
        onChange={(e) => setValue(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }} />
      {error && <small role="alert">{error}</small>}
    </label>
  );
}

function ProjectPathInput({ project, save }: { project: Project; save: (p: Project, path: string) => Promise<void> }) {
  const [value, setValue] = useState(project.path);
  const [info, setInfo] = usePathInspection(value === project.path ? "" : value);
  const [error, setError] = useState("");
  const commit = () => {
    if (value.trim() === project.path || !info || info.error) return;
    save(project, value.trim()).then(() => setError(""), (e: Error) => setError(e.message));
  };
  return (
    <div className="update-command" title="Repository checkout the project's agents and git page work in">
      Repository path
      <PathField value={value} onChange={setValue} info={info} setInfo={setInfo} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }} />
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
