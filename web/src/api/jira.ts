import type { JiraFilters } from "../../../src/jira";
import type { JiraImportResult, JiraIssue } from "../types";

export interface JiraStatus { configured: boolean; site: string | null; setup: string | null }
export interface JiraPage { site: string; jql: string; issues: JiraIssue[]; next: string | null }

const read = async <T>(r: Response): Promise<T> => {
  const body = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(body.error ?? `${r.status} ${r.statusText}`);
  return body;
};

export const fetchJiraStatus = () => fetch("/api/jira/status").then((r) => read<JiraStatus>(r));

export const fetchJiraIssues = (projectId: string, filters: JiraFilters, jql: string, next: string | null): Promise<JiraPage> => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...filters, labels: filters.labels?.join(","), jql, next })) if (v) q.set(k, String(v));
  return fetch(`/api/projects/${projectId}/jira-issues?${q}`).then((r) => read<JiraPage>(r));
};

export const importJiraIssues = (projectId: string, body: { keys: string[]; status: "backlog" | "todo"; comment: boolean; transition?: string }): Promise<JiraImportResult> =>
  fetch(`/api/projects/${projectId}/import-jira`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => read<JiraImportResult>(r));
