import { Workflow as WorkflowIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { fetchWorkflows, setTaskWorkflow, type Workflow } from "../api/workflows";
import type { Project } from "../Sidebar";
import type { Task } from "../types";

// Task's own workflow wins over the project default; null on both means the plain single-session launch.
export function WorkflowChip({ t, project }: { t: Task; project?: Project }) {
  const [workflows, setWorkflows] = useState<Workflow[] | null>(null);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!project) return;
    let stop = false;
    fetchWorkflows(project.id).then((w) => { if (!stop) setWorkflows(w); }, () => {});
    return () => { stop = true; };
  }, [project?.id, t.workflow_id, project?.default_workflow_id]);
  if (!project) return null;
  const effectiveId = t.workflow_id ?? project.default_workflow_id;
  const current = workflows?.find((w) => w.id === effectiveId);
  const name = effectiveId ? current?.name ?? "…" : "none";
  const change = (value: string) => {
    setEditing(false);
    void setTaskWorkflow(t.id, value === "" ? null : value).catch((e: Error) => alert(e.message));
  };
  return (
    <span className="workflow-chip">
      <WorkflowIcon />
      {editing ? (
        <select className="input" autoFocus aria-label="Task workflow" value={t.workflow_id ?? ""} onChange={(e) => change(e.target.value)} onBlur={() => setEditing(false)}>
          <option value="">{project.default_workflow_id ? `Project default (${workflows?.find((w) => w.id === project.default_workflow_id)?.name ?? "…"})` : "None (plain launch)"}</option>
          {(workflows ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
      ) : <>
        <span>Workflow: {effectiveId ? <a href={`#/workflows/${project.id}/${effectiveId}`}>{name}</a> : name}{!t.workflow_id && effectiveId && <small className="muted"> (project default)</small>}</span>
        <button type="button" className="quiet" onClick={() => setEditing(true)}>Change</button>
      </>}
    </span>
  );
}
