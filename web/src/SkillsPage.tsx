import { ArrowLeft, Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createSkill, deleteSkill, enableSkill, fetchSkill, fetchSkills, updateSkill, type Skill, type SkillInput, type SkillMeta } from "./api/skills";
import { Markdown } from "./markdown/Markdown";
import type { Project } from "./Sidebar";
import { EmptyState, ErrorBanner, SkeletonLines } from "./ui";
import "./SkillsPage.css";

type Mode = { kind: "view"; id: string } | { kind: "new" } | { kind: "edit"; id: string } | { kind: "none" };

const groupLabel = (s: SkillMeta) => s.source === "project" ? "Project skills" : `Presets · ${s.category ?? "other"}`;

export function SkillsPage({ project, onBack }: { project: Project; onBack: () => void }) {
  const [skills, setSkills] = useState<SkillMeta[] | null>(null);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<Mode>({ kind: "none" });
  const [current, setCurrent] = useState<Skill | null>(null);

  const load = useCallback(() => fetchSkills(project.id).then(setSkills, (e: Error) => setError(e.message)), [project.id]);
  useEffect(() => { setSkills(null); setMode({ kind: "none" }); setCurrent(null); load(); }, [load]);

  const id = mode.kind === "view" || mode.kind === "edit" ? mode.id : null;
  useEffect(() => {
    if (!id) return setCurrent(null);
    let stop = false;
    fetchSkill(project.id, id).then((s) => { if (!stop) setCurrent(s); }, (e: Error) => { if (!stop) setError(e.message); });
    return () => { stop = true; };
  }, [project.id, id]);

  const replace = (s: SkillMeta) => setSkills((all) => (all ?? []).map((x) => (x.id === s.id ? { ...x, ...s } : x)));
  const toggle = (s: SkillMeta, enabled: boolean) => enableSkill(project.id, s.id, enabled).then((u) => { replace(u); if (current?.id === u.id) setCurrent(u); }, (e: Error) => setError(e.message));

  const save = async (input: SkillInput) => {
    const saved = mode.kind === "edit" ? await updateSkill(project.id, mode.id, input) : await createSkill(project.id, input);
    await load();
    setMode({ kind: "view", id: saved.id });
  };
  const remove = async (s: Skill) => {
    if (!confirm(`Delete skill ${s.name}?`)) return;
    await deleteSkill(project.id, s.id).catch((e: Error) => setError(e.message));
    setMode({ kind: "none" });
    await load();
  };

  const groups = new Map<string, SkillMeta[]>();
  for (const s of skills ?? []) groups.set(groupLabel(s), [...(groups.get(groupLabel(s)) ?? []), s]);
  if (!groups.has("Project skills")) groups.set("Project skills", []);
  const enabledCount = skills?.filter((s) => s.enabled).length ?? 0;

  return (
    <main className="skills">
      <div className="skills-head">
        <button className="quiet" onClick={onBack}><ArrowLeft /> Board</button>
        <h2>Skills</h2>
        <span className="muted">{project.name} · {enabledCount} enabled</span>
        <span className="skills-head-right">
          <button className="primary" onClick={() => setMode({ kind: "new" })}><Plus /> New skill</button>
        </span>
      </div>
      {error && <ErrorBanner onDismiss={() => setError("")}>{error}</ErrorBanner>}
      <div className="skills-body">
        <aside className="skills-list" aria-label="Skills">
          {skills === null ? <SkeletonLines n={8} /> : [...groups].map(([label, items]) => (
            <section key={label}>
              <h3>{label}</h3>
              {items.length === 0 && <p className="muted">None yet. Enabled skills are installed into every agent worktree of this project.</p>}
              {items.map((s) => (
                <div key={s.id} className={`skill-row ${id === s.id ? "on" : ""}`}>
                  <input type="checkbox" checked={!!s.enabled} aria-label={`Enable ${s.name}`} title="Install this skill for agents working in this project" onChange={(e) => toggle(s, e.target.checked)} />
                  <button className="quiet skill-name" onClick={() => setMode({ kind: "view", id: s.id })} title={s.description}>
                    <span className="mono">{s.name}</span>
                    <span className="muted desc">{s.description}</span>
                  </button>
                </div>
              ))}
            </section>
          ))}
        </aside>
        <section className="skills-detail">
          {mode.kind === "none" && <EmptyState title="Pick a skill to preview it" hint="Presets come from github.com/mattpocock/skills and are read-only. Project skills are yours to edit." />}
          {(mode.kind === "new" || (mode.kind === "edit" && current)) && (
            <SkillEditor key={mode.kind === "edit" ? mode.id : "new"} initial={mode.kind === "edit" ? current : null} onSave={save} onCancel={() => setMode(mode.kind === "edit" ? { kind: "view", id: mode.id } : { kind: "none" })} />
          )}
          {mode.kind === "view" && (current && current.id === mode.id ? <SkillView skill={current} onEdit={() => setMode({ kind: "edit", id: current.id })} onDelete={() => remove(current)} /> : <SkeletonLines n={6} />)}
        </section>
      </div>
    </main>
  );
}

function SkillView({ skill, onEdit, onDelete }: { skill: Skill; onEdit: () => void; onDelete: () => void }) {
  return (
    <>
      <div className="skill-title">
        <h3 className="mono">{skill.name}</h3>
        <span className={`badge ${skill.source === "preset" ? "" : "accent"}`}>{skill.source === "preset" ? `preset · ${skill.category}` : "project"}</span>
        {skill.enabled && <span className="badge ok">Enabled</span>}
        {skill.source === "project" && <span className="skill-title-right">
          <button onClick={onEdit}>Edit</button>
          <button className="danger" onClick={onDelete}>Delete</button>
        </span>}
      </div>
      {skill.description && <p className="muted">{skill.description}</p>}
      {skill.files.length > 0 && <p className="muted skill-files">Also installs: {skill.files.join(", ")}</p>}
      <Markdown text={skill.body} className="skill-preview" />
    </>
  );
}

function SkillEditor({ initial, onSave, onCancel }: { initial: Skill | null; onSave: (input: SkillInput) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError("");
    try { await onSave({ name, description, body }); } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setSaving(false); }
  };
  return (
    <form className="skill-editor" onSubmit={submit}>
      <label>Name <input className="input mono" value={name} onChange={(e) => setName(e.target.value)} placeholder="my-skill" pattern="[a-z0-9][a-z0-9-]{0,63}" required autoFocus={!initial} /></label>
      <label>Description <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="When should an agent use this skill?" /></label>
      <div className="skill-editor-tabs" role="group" aria-label="Editor mode">
        <button type="button" className={preview ? "quiet" : "on"} aria-pressed={!preview} onClick={() => setPreview(false)}>Write</button>
        <button type="button" className={preview ? "on" : "quiet"} aria-pressed={preview} onClick={() => setPreview(true)}>Preview</button>
      </div>
      {preview
        ? <div className="skill-editor-preview"><Markdown text={body || "*Nothing to preview yet.*"} className="skill-preview" /></div>
        : <textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder="# My skill&#10;&#10;Instructions in Markdown. This becomes SKILL.md." aria-label="Skill body (Markdown)" spellCheck={false} />}
      {error && <div role="alert" className="skill-editor-error">{error}</div>}
      <div className="skill-editor-actions">
        <button type="button" onClick={onCancel} disabled={saving}>Cancel</button>
        <button className="primary" disabled={saving}>{saving ? "Saving…" : initial ? "Save" : "Create skill"}</button>
      </div>
    </form>
  );
}
