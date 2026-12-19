import { ArrowLeft, Copy, Plus, Star, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { fetchSkills, type SkillMeta } from "../api/skills";
import { createWorkflow, deleteWorkflow, duplicateWorkflow, fetchWorkflowTemplates, fetchWorkflows, saveWorkflow, setDefaultWorkflow, type Workflow, type WorkflowTemplate } from "../api/workflows";
import type { Project } from "../Sidebar";
import { EmptyState, ErrorBanner, SkeletonLines } from "../ui";
import { WorkflowEditor } from "./WorkflowEditor";
import { NODE_LABELS } from "./graph";
import "./WorkflowsPage.css";

export const workflowHash = (projectId: string, workflowId?: string | null) => `#/workflows/${projectId}${workflowId ? `/${workflowId}` : ""}`;

export function WorkflowsPage({ project, selectedId, onBack }: { project: Project; selectedId: string | null; onBack: () => void }) {
  const [workflows, setWorkflows] = useState<Workflow[] | null>(null);
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [skills, setSkills] = useState<SkillMeta[]>([]);
  const [error, setError] = useState("");
  const [gallery, setGallery] = useState(false);
  const fail = (e: Error) => setError(e.message);

  const load = useCallback(() => fetchWorkflows(project.id).then(setWorkflows, fail), [project.id]);
  useEffect(() => { setWorkflows(null); setGallery(false); load(); fetchSkills(project.id).then(setSkills, fail); }, [load, project.id]);
  useEffect(() => { fetchWorkflowTemplates().then(setTemplates, fail); }, []);

  const select = (id: string | null) => { location.hash = workflowHash(project.id, id); setGallery(false); };
  const replace = (w: Workflow) => setWorkflows((all) => (all ?? []).map((x) => (x.id === w.id ? w : x)));
  const current = workflows?.find((w) => w.id === selectedId) ?? null;
  useEffect(() => { if (workflows && selectedId && !current) select(workflows[0]?.id ?? null); }, [workflows, selectedId, current]);

  const start = async (t: WorkflowTemplate | null) => {
    const taken = new Set((workflows ?? []).map((w) => w.name));
    const base = t?.name ?? "blank";
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base} ${n}`;
    try {
      const w = await createWorkflow(project.id, t ? { name, template: t.name } : { name, description: "", document: { entry: "implement", nodes: [{ id: "implement", type: "implement", position: { x: 0, y: 0 } }], edges: [] } });
      await load();
      select(w.id);
    } catch (e) { fail(e as Error); }
  };
  const rename = (w: Workflow, name: string) => { if (name.trim() && name !== w.name) saveWorkflow(w.id, { name: name.trim() }).then((u) => replace(u), fail); };
  const describe = (w: Workflow, description: string) => { if (description !== w.description) saveWorkflow(w.id, { description }).then((u) => replace(u), fail); };
  const duplicate = (w: Workflow) => duplicateWorkflow(w.id).then(async (d) => { await load(); select(d.id); }, fail);
  const remove = async (w: Workflow) => {
    if (!confirm(`Delete workflow ${w.name}? Tasks using it fall back to the plain launch.`)) return;
    await deleteWorkflow(w.id).catch(fail);
    await load();
    select(null);
  };
  const makeDefault = (id: string | null) => setDefaultWorkflow(project.id, id).then(() => load(), fail);

  return (
    <main className="wf">
      <div className="wf-head">
        <button className="quiet" onClick={onBack}><ArrowLeft /> Board</button>
        <h2>Workflows</h2>
        <span className="muted">{project.name}</span>
        <span className="wf-head-right"><button className="primary" onClick={() => setGallery(true)}><Plus /> New workflow</button></span>
      </div>
      {error && <ErrorBanner onDismiss={() => setError("")}>{error}</ErrorBanner>}
      <div className="wf-page-body">
        <aside className="wf-list" aria-label="Workflows">
          {workflows === null ? <SkeletonLines n={4} /> : workflows.length === 0 ? <p className="muted">No workflows yet. Start from a template.</p> : workflows.map((w) => (
            <button key={w.id} className={`wf-list-item ${!gallery && w.id === selectedId ? "on" : ""}`} onClick={() => select(w.id)}>
              <span className="name">{w.name}{project.default_workflow_id === w.id && <Star className="default" aria-label="Project default" />}</span>
              <span className="muted">v{w.version} · {w.document.nodes.length} steps</span>
            </button>
          ))}
          {project.default_workflow_id && <button className="quiet" onClick={() => makeDefault(null)}>Clear project default</button>}
        </aside>
        <section className="wf-main">
          {gallery || (workflows && workflows.length === 0) ? <Gallery templates={templates} onPick={start} onCancel={workflows?.length ? () => setGallery(false) : undefined} />
          : !workflows ? <SkeletonLines n={6} />
          : !current ? <EmptyState title="Pick a workflow" hint="Workflows describe the steps an agent runs for a task: plan, implement, test, review, and how they branch." />
          : <>
            <div className="wf-title">
              <input className="wf-name" defaultValue={current.name} key={`${current.id}-name`} aria-label="Workflow name" onBlur={(e) => rename(current, e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
              <input className="wf-desc" defaultValue={current.description} key={`${current.id}-desc`} aria-label="Workflow description" placeholder="Describe when to use this workflow" onBlur={(e) => describe(current, e.target.value)} />
              <span className="wf-title-right">
                <button onClick={() => duplicate(current)}><Copy /> Duplicate</button>
                <button className="danger" onClick={() => remove(current)}><Trash2 /> Delete</button>
              </span>
            </div>
            <WorkflowEditor workflow={current} skills={skills} isDefault={project.default_workflow_id === current.id} onSaved={replace} onSetDefault={() => makeDefault(current.id)} onError={setError} />
          </>}
        </section>
      </div>
    </main>
  );
}

function Gallery({ templates, onPick, onCancel }: { templates: WorkflowTemplate[]; onPick: (t: WorkflowTemplate | null) => void; onCancel?: () => void }) {
  return (
    <div className="wf-gallery">
      <h3>Start from a template</h3>
      <div className="wf-gallery-grid">
        {templates.map((t) => (
          <button key={t.name} className="wf-template" onClick={() => onPick(t)}>
            <strong>{t.name}</strong>
            <span className="muted">{t.description}</span>
            <span className="wf-template-steps">{t.document.nodes.map((n) => n.label ?? NODE_LABELS[n.type]).join(" → ")}</span>
          </button>
        ))}
        <button className="wf-template blank" onClick={() => onPick(null)}>
          <strong>Blank</strong>
          <span className="muted">A single implement step. Build the rest yourself.</span>
        </button>
      </div>
      {onCancel && <button className="quiet" onClick={onCancel}>Cancel</button>}
    </div>
  );
}
