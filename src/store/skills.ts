import type { DatabaseSync } from "node:sqlite";
import { newId, now } from "./db.js";
import { StoreError } from "./types.js";
import type { ProjectSkill } from "./types.js";
import type { Store } from "../store.js";

const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface SkillInput { name?: unknown; description?: unknown; body?: unknown }

export class SkillStore {
  constructor(private db: DatabaseSync, private store: Store) {}

  projectSkills(projectId: string): ProjectSkill[] {
    this.store.getProject(projectId);
    return this.db.prepare("SELECT * FROM skills WHERE project_id = ? ORDER BY name").all(projectId) as unknown as ProjectSkill[];
  }

  getProjectSkill(id: string): ProjectSkill {
    const row = this.db.prepare("SELECT * FROM skills WHERE id = ?").get(id) as unknown as ProjectSkill | undefined;
    if (!row) throw new StoreError(`skill ${id} not found`);
    return row;
  }

  private validate(input: SkillInput, current?: ProjectSkill) {
    const name = input.name === undefined ? current?.name : String(input.name).trim();
    if (!name || !NAME.test(name)) throw new StoreError("skill name must be 1-64 lowercase letters, digits or hyphens, starting with a letter or digit");
    const description = input.description === undefined ? (current?.description ?? "") : String(input.description).trim();
    const body = input.body === undefined ? (current?.body ?? "") : String(input.body);
    if (!body.trim()) throw new StoreError("skill body is required");
    return { name, description, body };
  }

  createSkill(projectId: string, input: SkillInput): ProjectSkill {
    this.store.getProject(projectId);
    const { name, description, body } = this.validate(input);
    if (this.db.prepare("SELECT 1 FROM skills WHERE project_id = ? AND name = ?").get(projectId, name)) throw new StoreError(`skill ${name} already exists in this project`);
    const id = newId();
    const ts = now();
    this.db.prepare("INSERT INTO skills (id, project_id, name, description, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, projectId, name, description, body, ts, ts);
    return this.getProjectSkill(id);
  }

  updateSkill(id: string, input: SkillInput): ProjectSkill {
    const current = this.getProjectSkill(id);
    const { name, description, body } = this.validate(input, current);
    if (name !== current.name && this.db.prepare("SELECT 1 FROM skills WHERE project_id = ? AND name = ?").get(current.project_id, name)) throw new StoreError(`skill ${name} already exists in this project`);
    this.db.prepare("UPDATE skills SET name = ?, description = ?, body = ?, updated_at = ? WHERE id = ?").run(name, description, body, now(), id);
    return this.getProjectSkill(id);
  }

  deleteSkill(id: string): void {
    const skill = this.getProjectSkill(id);
    this.db.prepare("DELETE FROM project_skills WHERE project_id = ? AND skill = ?").run(skill.project_id, `project:${id}`);
    this.db.prepare("DELETE FROM skills WHERE id = ?").run(id);
  }

  enabledSkills(projectId: string): string[] {
    return (this.db.prepare("SELECT skill FROM project_skills WHERE project_id = ? ORDER BY skill").all(projectId) as { skill: string }[]).map((r) => r.skill);
  }

  setSkillEnabled(projectId: string, skillId: string, on: boolean): string[] {
    this.store.getProject(projectId);
    if (on) this.db.prepare("INSERT OR IGNORE INTO project_skills (project_id, skill) VALUES (?, ?)").run(projectId, skillId);
    else this.db.prepare("DELETE FROM project_skills WHERE project_id = ? AND skill = ?").run(projectId, skillId);
    return this.enabledSkills(projectId);
  }
}
