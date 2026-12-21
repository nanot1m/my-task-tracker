import type { ImportResult, Issue } from "../types";

export const fetchIssues = async (projectId: string, state: "open" | "closed" | "all"): Promise<{ repo: string; issues: Issue[] }> => {
  const r = await fetch(`/api/projects/${projectId}/issues?state=${state}`);
  const body = (await r.json().catch(() => ({}))) as { repo: string; issues: Issue[] } & { error?: string };
  if (!r.ok) throw new Error(body.error ?? `${r.status} ${r.statusText}`);
  return body;
};

export const importIssues = async (projectId: string, body: { ids: number[]; status: "backlog" | "todo"; comment: boolean }): Promise<ImportResult> => {
  const r = await fetch(`/api/projects/${projectId}/import-issues`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await r.json().catch(() => ({}))) as ImportResult & { error?: string };
  if (!r.ok) throw new Error(data.error ?? `${r.status} ${r.statusText}`);
  return data;
};
