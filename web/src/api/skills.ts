export interface SkillMeta { id: string; name: string; description: string; source: "preset" | "project"; category: string | null; files: string[]; enabled?: boolean }
export interface Skill extends SkillMeta { body: string }
export type SkillInput = { name: string; description: string; body: string };

const jsonBody = (method: string, body?: object) => ({ method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

const parse = async <T>(r: Response): Promise<T> => {
  const body = (await r.json().catch(() => ({ error: r.statusText }))) as T & { error?: string };
  if (!r.ok) throw new Error(body.error || r.statusText);
  return body;
};

export const fetchSkills = (projectId: string) => fetch(`/api/projects/${projectId}/skills`).then((r) => parse<SkillMeta[]>(r));
export const fetchSkill = (projectId: string, id: string) => fetch(`/api/skills/${encodeURIComponent(id)}?project=${projectId}`).then((r) => parse<Skill>(r));
export const enableSkill = (projectId: string, id: string, enabled: boolean) =>
  fetch(`/api/projects/${projectId}/skills/${encodeURIComponent(id)}/enable`, jsonBody("POST", { enabled })).then((r) => parse<Skill>(r));
export const createSkill = (projectId: string, input: SkillInput) => fetch(`/api/projects/${projectId}/skills`, jsonBody("POST", input)).then((r) => parse<Skill>(r));
export const updateSkill = (projectId: string, id: string, input: SkillInput) =>
  fetch(`/api/projects/${projectId}/skills/${encodeURIComponent(id)}`, jsonBody("PUT", input)).then((r) => parse<Skill>(r));
export const deleteSkill = (projectId: string, id: string) => fetch(`/api/projects/${projectId}/skills/${encodeURIComponent(id)}`, { method: "DELETE" }).then((r) => parse<{ deleted: string }>(r));
