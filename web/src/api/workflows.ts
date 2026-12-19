import type { WorkflowDocument } from "../../../src/workflow";

export interface Workflow { id: string; project_id: string; name: string; description: string; version: number; document: WorkflowDocument; created_at: string; updated_at: string }
export interface WorkflowVersion { workflow_id: string; version: number; actor: string; created_at: string }
export interface WorkflowTemplate { name: string; description: string; document: WorkflowDocument }
export interface WorkflowInput { name?: string; description?: string; document?: WorkflowDocument; template?: string }

const jsonBody = (method: string, body?: object) => ({ method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

const parse = async <T>(r: Response): Promise<T> => {
  const body = (await r.json().catch(() => ({ error: r.statusText }))) as T & { error?: string };
  if (!r.ok) throw new Error(body.error || r.statusText);
  return body;
};

export const fetchWorkflows = (projectId: string) => fetch(`/api/projects/${projectId}/workflows`).then((r) => parse<Workflow[]>(r));
export const fetchWorkflow = (id: string, version?: number) => fetch(`/api/workflows/${id}${version === undefined ? "" : `?version=${version}`}`).then((r) => parse<Workflow>(r));
export const fetchWorkflowVersions = (id: string) => fetch(`/api/workflows/${id}/versions`).then((r) => parse<WorkflowVersion[]>(r));
export const fetchWorkflowTemplates = () => fetch("/api/workflow-templates").then((r) => parse<WorkflowTemplate[]>(r));
export const createWorkflow = (projectId: string, input: WorkflowInput) => fetch(`/api/projects/${projectId}/workflows`, jsonBody("POST", input)).then((r) => parse<Workflow>(r));
export const saveWorkflow = (id: string, input: WorkflowInput) => fetch(`/api/workflows/${id}`, jsonBody("PUT", input)).then((r) => parse<Workflow>(r));
export const duplicateWorkflow = (id: string, name?: string) => fetch(`/api/workflows/${id}/duplicate`, jsonBody("POST", { name })).then((r) => parse<Workflow>(r));
export const deleteWorkflow = (id: string) => fetch(`/api/workflows/${id}`, { method: "DELETE" }).then((r) => parse<{ deleted: string }>(r));
export const setDefaultWorkflow = (projectId: string, workflowId: string | null) =>
  fetch(`/api/projects/${projectId}/default-workflow`, jsonBody("POST", { workflow_id: workflowId })).then((r) => parse<{ default_workflow_id: string | null }>(r));
export const setTaskWorkflow = (taskId: string, workflowId: string | null) => fetch(`/api/tasks/${taskId}/workflow`, jsonBody("POST", { workflow_id: workflowId })).then((r) => parse<unknown>(r));
