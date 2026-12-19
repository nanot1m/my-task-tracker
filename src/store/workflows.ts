import type { DatabaseSync } from "node:sqlite";
import { newId, now, transaction } from "./db.js";
import { StoreError } from "./types.js";
import type { Project, Task, Workflow, WorkflowVersion } from "./types.js";
import type { Store } from "../store.js";
import { validateWorkflow, workflowTemplate, type WorkflowDocument } from "../workflow.js";

interface Row { id: string; project_id: string; name: string; description: string; version: number; document: string; created_at: string; updated_at: string }
const hydrate = (r: Row): Workflow => ({ ...r, document: JSON.parse(r.document) as WorkflowDocument });

export interface WorkflowInput { name?: string; description?: string; document?: unknown; template?: string }

export class WorkflowStore {
  constructor(private db: DatabaseSync, private store: Store) {}

  workflows(projectId: string): Workflow[] {
    this.store.getProject(projectId);
    return (this.db.prepare("SELECT * FROM workflows WHERE project_id = ? ORDER BY name").all(projectId) as unknown as Row[]).map(hydrate);
  }

  getWorkflow(id: string, version?: number): Workflow {
    const row = this.db.prepare("SELECT * FROM workflows WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new StoreError(`workflow ${id} not found`);
    const current = hydrate(row);
    if (version === undefined || version === current.version) return current;
    const old = this.db.prepare("SELECT document, created_at FROM workflow_versions WHERE workflow_id = ? AND version = ?").get(id, version) as { document: string; created_at: string } | undefined;
    if (!old) throw new StoreError(`workflow ${id} has no version ${version}`);
    return { ...current, version, document: JSON.parse(old.document) as WorkflowDocument, updated_at: old.created_at };
  }

  workflowVersions(id: string): WorkflowVersion[] {
    this.getWorkflow(id);
    return this.db.prepare("SELECT workflow_id, version, actor, created_at FROM workflow_versions WHERE workflow_id = ? ORDER BY version DESC").all(id) as unknown as WorkflowVersion[];
  }

  createWorkflow(actor: string, projectId: string, input: WorkflowInput): Workflow {
    this.store.getProject(projectId);
    const template = input.template ? workflowTemplate(input.template) : null;
    const name = (input.name ?? template?.name ?? "").trim();
    if (!name) throw new StoreError("workflow name is required");
    if (this.byName(projectId, name)) throw new StoreError(`workflow ${name} already exists in this project`);
    const document = validateWorkflow(input.document ?? template?.document);
    const id = newId();
    const ts = now();
    transaction(this.db, () => {
      this.db.prepare("INSERT INTO workflows (id, project_id, name, description, version, document, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)")
        .run(id, projectId, name, input.description ?? template?.description ?? "", JSON.stringify(document), ts, ts);
      this.snapshot(id, 1, document, actor, ts);
    });
    return this.getWorkflow(id);
  }

  // Every save that changes the document bumps the version and keeps the previous one; renames alone do not.
  saveWorkflow(actor: string, id: string, input: WorkflowInput): Workflow {
    const current = this.getWorkflow(id);
    const name = (input.name ?? current.name).trim();
    if (!name) throw new StoreError("workflow name is required");
    const clash = this.byName(current.project_id, name);
    if (clash && clash.id !== id) throw new StoreError(`workflow ${name} already exists in this project`);
    const document = input.document === undefined ? current.document : validateWorkflow(input.document);
    const changed = JSON.stringify(document) !== JSON.stringify(current.document);
    const version = changed ? current.version + 1 : current.version;
    const ts = now();
    transaction(this.db, () => {
      this.db.prepare("UPDATE workflows SET name = ?, description = ?, version = ?, document = ?, updated_at = ? WHERE id = ?")
        .run(name, input.description ?? current.description, version, JSON.stringify(document), ts, id);
      if (changed) this.snapshot(id, version, document, actor, ts);
    });
    return this.getWorkflow(id);
  }

  duplicateWorkflow(actor: string, id: string, name?: string): Workflow {
    const source = this.getWorkflow(id);
    let candidate = name?.trim() || `${source.name} copy`;
    for (let n = 2; this.byName(source.project_id, candidate); n++) candidate = `${name?.trim() || source.name + " copy"} ${n}`;
    return this.createWorkflow(actor, source.project_id, { name: candidate, description: source.description, document: source.document });
  }

  deleteWorkflow(id: string): { deleted: string; detached_tasks: number } {
    this.getWorkflow(id);
    return transaction(this.db, () => {
      this.db.prepare("UPDATE projects SET default_workflow_id = NULL WHERE default_workflow_id = ?").run(id);
      const detached = Number(this.db.prepare("UPDATE tasks SET workflow_id = NULL WHERE workflow_id = ?").run(id).changes);
      this.db.prepare("DELETE FROM workflow_versions WHERE workflow_id = ?").run(id);
      this.db.prepare("DELETE FROM workflows WHERE id = ?").run(id);
      return { deleted: id, detached_tasks: detached };
    });
  }

  setDefaultWorkflow(projectId: string, workflowId: string | null): Project {
    this.store.getProject(projectId);
    if (workflowId !== null) this.assertInProject(workflowId, projectId);
    this.db.prepare("UPDATE projects SET default_workflow_id = ? WHERE id = ?").run(workflowId, projectId);
    return this.store.getProject(projectId);
  }

  setTaskWorkflow(actor: string, taskId: string, workflowId: string | null): Task {
    const task = this.store.get(taskId);
    if (workflowId !== null) {
      if (!task.project_id) throw new StoreError(`task ${taskId} has no project`);
      this.assertInProject(workflowId, task.project_id);
    }
    this.db.prepare("UPDATE tasks SET workflow_id = ?, updated_at = ? WHERE id = ?").run(workflowId, now(), taskId);
    const name = workflowId ? this.getWorkflow(workflowId).name : null;
    this.db.prepare("INSERT INTO events (task_id, actor, kind, body, created_at) VALUES (?, ?, 'update', ?, ?)").run(taskId, actor, name ? `workflow: ${name}` : "workflow cleared", now());
    return this.store.get(taskId);
  }

  // The task's own workflow wins over the project default; null means the plain single-session launch.
  workflowForTask(task: Task): Workflow | null {
    const id = task.workflow_id ?? (task.project_id ? this.store.getProject(task.project_id).default_workflow_id : null);
    return id ? this.getWorkflow(id) : null;
  }

  private assertInProject(workflowId: string, projectId: string) {
    const w = this.getWorkflow(workflowId);
    if (w.project_id !== projectId) throw new StoreError(`workflow ${workflowId} belongs to another project`);
  }

  private byName(projectId: string, name: string): Row | undefined {
    return this.db.prepare("SELECT * FROM workflows WHERE project_id = ? AND name = ?").get(projectId, name) as Row | undefined;
  }

  private snapshot(id: string, version: number, document: WorkflowDocument, actor: string, ts: string) {
    this.db.prepare("INSERT INTO workflow_versions (workflow_id, version, document, actor, created_at) VALUES (?, ?, ?, ?, ?)").run(id, version, JSON.stringify(document), actor, ts);
  }
}
