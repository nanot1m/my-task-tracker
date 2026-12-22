import { StoreError } from "../store/types.js";
import type { Fetch } from "./oauth.js";

export interface JiraAuth {
  cloudId: string;
  token(): Promise<string>;
  refresh(): Promise<string>;
}

export interface JiraClientOptions { fetch?: Fetch; maxRetries?: number; maxWaitMs?: number; sleep?: (ms: number) => Promise<void> }

export interface JiraIssue { id: string; key: string; self: string; fields: Record<string, unknown> }
export interface SearchResult { issues: JiraIssue[]; nextPageToken: string | null; isLast: boolean }
export interface Transition { id: string; name: string; to: { id: string; name: string } }

export const API_BASE = "https://api.atlassian.com/ex/jira";

const retryAfterMs = (r: Response, fallback: number) => {
  const h = r.headers.get("retry-after");
  if (!h) return fallback;
  const secs = Number(h);
  if (Number.isFinite(secs)) return secs * 1000;
  const at = Date.parse(h);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : fallback;
};

export const adfText = (text: string) => ({
  type: "doc", version: 1,
  content: text.split(/\n{2,}/).map((p) => ({ type: "paragraph", content: p ? [{ type: "text", text: p }] : [] })),
});

// One refresh on 401, then bounded retries on 429/5xx honouring Retry-After.
export class JiraClient {
  private f: Fetch;
  private maxRetries: number;
  private maxWaitMs: number;
  private sleep: (ms: number) => Promise<void>;

  constructor(private auth: JiraAuth, o: JiraClientOptions = {}) {
    this.f = o.fetch ?? fetch;
    this.maxRetries = o.maxRetries ?? 3;
    this.maxWaitMs = o.maxWaitMs ?? 30_000;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let token = await this.auth.token();
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const r = await this.f(`${API_BASE}/${this.auth.cloudId}/rest/api/3${path}`, {
        method, body: body === undefined ? undefined : JSON.stringify(body),
        headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      });
      if (r.status === 401 && !refreshed) { refreshed = true; token = await this.auth.refresh(); continue; }
      if ((r.status === 429 || r.status >= 500) && attempt < this.maxRetries) {
        const wait = Math.min(retryAfterMs(r, 1000 * 2 ** attempt), this.maxWaitMs);
        await this.sleep(wait);
        continue;
      }
      if (!r.ok) {
        const data = (await r.json().catch(() => ({}))) as { errorMessages?: string[]; errors?: Record<string, string> };
        const detail = [...(data.errorMessages ?? []), ...Object.values(data.errors ?? {})].join("; ");
        throw new StoreError(`Jira ${method} ${path} failed with ${r.status}${detail ? `: ${detail}` : ""}`);
      }
      if (r.status === 204) return undefined as T;
      return (await r.json()) as T;
    }
  }

  search(jql: string, o: { fields?: string[]; maxResults?: number; nextPageToken?: string } = {}) {
    return this.request<SearchResult>("POST", "/search/jql", { jql, fields: o.fields ?? ["summary", "status", "assignee", "issuetype", "updated"], maxResults: o.maxResults ?? 50, ...(o.nextPageToken ? { nextPageToken: o.nextPageToken } : {}) })
      .then((r) => ({ issues: r.issues ?? [], nextPageToken: r.nextPageToken ?? null, isLast: r.isLast ?? !r.nextPageToken }));
  }

  getIssue(key: string, fields?: string[]) {
    const q = fields ? `?fields=${encodeURIComponent(fields.join(","))}` : "";
    return this.request<JiraIssue>("GET", `/issue/${encodeURIComponent(key)}${q}`);
  }

  addComment(key: string, text: string) {
    return this.request<{ id: string }>("POST", `/issue/${encodeURIComponent(key)}/comment`, { body: adfText(text) });
  }

  transitions(key: string) {
    return this.request<{ transitions: Transition[] }>("GET", `/issue/${encodeURIComponent(key)}/transitions`).then((r) => r.transitions ?? []);
  }

  transition(key: string, transitionId: string) {
    return this.request<void>("POST", `/issue/${encodeURIComponent(key)}/transitions`, { transition: { id: transitionId } });
  }
}
