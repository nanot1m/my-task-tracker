import type { JiraFilters } from "../../../src/jira-import";
import type { JiraImportResult, JiraIssue } from "../types";

export interface JiraAccount { account_id: string; name: string; email: string | null }
export interface JiraStatus { connected: boolean; pending: boolean; cloud_id: string | null; site_url: string | null; site_name: string | null; account: JiraAccount | null; expires_at: number | null }
export interface JiraApp { client_id: string | null; has_secret: boolean; source: "env" | "settings" | "none"; redirect_uri: string; secrets_backend: string }

const asJson = async <T>(r: Response): Promise<T> => {
  const body = (await r.json().catch(() => ({ error: r.statusText }))) as T & { error?: string };
  if (!r.ok) throw new Error(body.error || r.statusText);
  return body;
};
const post = (url: string, body: object = {}) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const fetchJiraApp = () => fetch("/api/jira/app").then((r) => asJson<JiraApp>(r));
export const saveJiraApp = (body: { client_id?: string; client_secret?: string }) => post("/api/jira/app", body).then((r) => asJson<JiraApp>(r));
export const fetchJiraStatus = (projectId: string) => fetch(`/api/projects/${projectId}/jira`).then((r) => asJson<JiraStatus>(r));
export const connectJira = (projectId: string) => post(`/api/projects/${projectId}/jira/connect`).then((r) => asJson<{ url: string; state: string }>(r));
export interface JiraPage { site: string; jql: string; issues: JiraIssue[]; next: string | null }
export const fetchJiraIssues = (projectId: string, filters: JiraFilters, jql: string, next: string | null): Promise<JiraPage> => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...filters, labels: filters.labels?.join(","), jql, next })) if (v) q.set(k, String(v));
  return fetch(`/api/projects/${projectId}/jira-issues?${q}`).then((r) => asJson<JiraPage>(r));
};
export const importJiraIssues = (projectId: string, body: { keys: string[]; status: "backlog" | "todo"; comment: boolean; transition?: string }) =>
  post(`/api/projects/${projectId}/import-jira`, body).then((r) => asJson<JiraImportResult>(r));
export const disconnectJira = (projectId: string) => post(`/api/projects/${projectId}/jira/disconnect`).then((r) => asJson<JiraStatus>(r));
