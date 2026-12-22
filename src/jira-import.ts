import { StoreError, type CreateInput, type InitialStatus, type Project, type Task } from "./store.js";
import type { Store } from "./store.js";
import type { TaskHook } from "./hooks.js";
import type { JiraClient } from "./jira/client.js";
import type { JiraConnector } from "./jira/connector.js";

export type StatusCategory = "new" | "indeterminate" | "done";

export interface JiraIssue {
  key: string;
  summary: string;
  description: string;
  type: string;
  type_icon: string | null;
  status: string;
  status_category: StatusCategory;
  priority: string | null;
  assignee: string | null;
  reporter: string | null;
  labels: string[];
  sprint: string | null;
  url: string;
  created_at: string;
  updated_at: string;
}

export interface JiraFilters {
  project?: string;
  type?: string;
  status_category?: StatusCategory;
  assignee?: string;
  sprint?: string;
  labels?: string[];
  text?: string;
}

export interface JiraImportOptions { status?: InitialStatus; comment?: boolean; transition?: string }
export interface JiraImportResult { created: Task[]; skipped: { key: string; task_id: string }[] }

const CATEGORY_NAMES: Record<StatusCategory, string> = { new: "To Do", indeterminate: "In Progress", done: "Done" };
const quote = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

// Newest-updated first unless the free-form query orders itself.
export function buildJql(f: JiraFilters = {}, jql = ""): string {
  const clauses: string[] = [];
  if (f.project?.trim()) clauses.push(`project = ${quote(f.project.trim())}`);
  if (f.type?.trim()) clauses.push(`issuetype = ${quote(f.type.trim())}`);
  if (f.status_category) clauses.push(`statusCategory = ${quote(CATEGORY_NAMES[f.status_category])}`);
  if (f.assignee?.trim()) clauses.push(f.assignee.trim() === "me" ? "assignee = currentUser()" : f.assignee.trim() === "none" ? "assignee is EMPTY" : `assignee = ${quote(f.assignee.trim())}`);
  if (f.sprint?.trim()) {
    const s = f.sprint.trim();
    clauses.push(s === "open" ? "sprint in openSprints()" : s === "future" ? "sprint in futureSprints()" : s === "none" ? "sprint is EMPTY" : `sprint = ${quote(s)}`);
  }
  for (const l of f.labels ?? []) if (l.trim()) clauses.push(`labels = ${quote(l.trim())}`);
  if (f.text?.trim()) clauses.push(`text ~ ${quote(f.text.trim())}`);
  const free = jql.trim();
  const orderAt = free.search(/\border\s+by\b/i);
  const where = orderAt >= 0 ? free.slice(0, orderAt).trim() : free;
  const order = orderAt >= 0 ? free.slice(orderAt) : "ORDER BY updated DESC";
  if (where) clauses.push(clauses.length ? `(${where})` : where);
  return `${clauses.join(" AND ")} ${order}`.trim();
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const named = (v: unknown): string | null => (v && typeof v === "object" ? str((v as { displayName?: unknown }).displayName ?? (v as { name?: unknown }).name) || null : str(v) || null);

type Adf = { type?: string; text?: string; content?: Adf[]; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[] };

const inline = (n: Adf): string => {
  if (n.type === "text") {
    let t = n.text ?? "";
    for (const m of n.marks ?? []) {
      if (m.type === "strong") t = `**${t}**`;
      else if (m.type === "em") t = `*${t}*`;
      else if (m.type === "code") t = `\`${t}\``;
      else if (m.type === "strike") t = `~~${t}~~`;
      else if (m.type === "link") t = `[${t}](${str(m.attrs?.href)})`;
    }
    return t;
  }
  if (n.type === "hardBreak") return "\n";
  if (n.type === "mention") return `@${str(n.attrs?.text).replace(/^@/, "")}`;
  if (n.type === "emoji") return str(n.attrs?.text) || str(n.attrs?.shortName);
  if (n.type === "inlineCard") return str(n.attrs?.url);
  if (n.type === "status") return `[${str(n.attrs?.text)}]`;
  if (n.type === "date") return new Date(Number(n.attrs?.timestamp)).toISOString().slice(0, 10);
  return (n.content ?? []).map(inline).join("");
};

const blocks = (nodes: Adf[] = [], indent = ""): string => nodes.map((n) => block(n, indent)).filter(Boolean).join("\n\n");

const list = (n: Adf, indent: string, bullet: (i: number) => string) =>
  (n.content ?? []).map((item, i) => {
    const [first, ...rest] = item.content ?? [];
    const head = first ? (first.type === "paragraph" ? inline(first) : block(first, indent + "  ")) : "";
    const tail = rest.length ? "\n" + blocks(rest).split("\n").map((l) => (l ? indent + "  " + l : l)).join("\n") : "";
    return `${indent}${bullet(i)}${item.type === "taskItem" ? (n.attrs?.state === "DONE" || item.attrs?.state === "DONE" ? "[x] " : "[ ] ") : ""}${head}${tail}`;
  }).join("\n");

const block = (n: Adf, indent: string): string => {
  switch (n.type) {
    case "paragraph": return inline(n);
    case "heading": return `${"#".repeat(Math.min(6, Math.max(1, Number(n.attrs?.level) || 1)))} ${inline(n)}`;
    case "bulletList": return list(n, indent, () => "- ");
    case "orderedList": return list(n, indent, (i) => `${(Number(n.attrs?.order) || 1) + i}. `);
    case "taskList": return list(n, indent, () => "- ");
    case "codeBlock": return `\`\`\`${str(n.attrs?.language)}\n${(n.content ?? []).map((c) => c.text ?? "").join("")}\n\`\`\``;
    case "blockquote": case "panel": case "expand": case "nestedExpand": return blocks(n.content).split("\n").map((l) => `> ${l}`).join("\n");
    case "rule": return "---";
    case "mediaSingle": case "mediaGroup": return (n.content ?? []).map((m) => `[attachment${m.attrs?.alt ? `: ${str(m.attrs.alt)}` : ""}]`).join(" ");
    case "table": {
      const rows = (n.content ?? []).map((r) => `| ${(r.content ?? []).map((c) => blocks(c.content).replace(/\n+/g, " ")).join(" | ")} |`);
      return rows.length ? [rows[0], `|${" --- |".repeat((n.content?.[0]?.content ?? []).length)}`, ...rows.slice(1)].join("\n") : "";
    }
    default: return n.content ? blocks(n.content, indent) : inline(n);
  }
};

// Jira Cloud (v3) returns Atlassian Document Format; Data Center (v2) returns wiki text, which is kept as is.
export const adfToMarkdown = (description: unknown): string =>
  typeof description === "string" ? description.trim() : description && typeof description === "object" ? blocks((description as Adf).content).trim() : "";

const sprintOf = (fields: Record<string, unknown>): string | null => {
  for (const [k, v] of Object.entries(fields)) {
    if (!k.startsWith("customfield_") && k !== "sprint") continue;
    const items = Array.isArray(v) ? v : v ? [v] : [];
    const sprints = items.filter((s): s is { name: string; state?: string } => !!s && typeof s === "object" && typeof (s as { name?: unknown }).name === "string" && "state" in s);
    if (sprints.length) return (sprints.find((s) => s.state === "active") ?? sprints.at(-1)!).name;
  }
  return null;
};

export function normalizeJiraIssue(raw: Record<string, unknown>, site: string): JiraIssue {
  const f = (raw.fields ?? {}) as Record<string, unknown>;
  const key = str(raw.key);
  const status = f.status as { name?: string; statusCategory?: { key?: string } } | undefined;
  const cat = status?.statusCategory?.key;
  return {
    key,
    summary: str(f.summary),
    description: adfToMarkdown(f.description),
    type: named(f.issuetype) ?? "Task",
    type_icon: str((f.issuetype as { iconUrl?: unknown } | undefined)?.iconUrl) || null,
    status: status?.name ?? "",
    status_category: cat === "done" || cat === "indeterminate" ? cat : "new",
    priority: named(f.priority),
    assignee: named(f.assignee),
    reporter: named(f.reporter),
    labels: Array.isArray(f.labels) ? f.labels.map(str).filter(Boolean) : [],
    sprint: sprintOf(f),
    url: `${site}/browse/${key}`,
    created_at: str(f.created),
    updated_at: str(f.updated),
  };
}

const FIELDS = ["summary", "description", "issuetype", "status", "priority", "assignee", "reporter", "labels", "created", "updated", "sprint", "customfield_10020"];
export const PAGE = 50;

export interface JiraPage { issues: JiraIssue[]; next: string | null }

export const searchIssues = async (client: JiraClient, site: string, jql: string, next: string | null = null, max = PAGE): Promise<JiraPage> => {
  const r = await client.search(jql, { fields: FIELDS, maxResults: max, nextPageToken: next ?? undefined });
  return { issues: r.issues.map((i) => normalizeJiraIssue(i as unknown as Record<string, unknown>, site)), next: r.isLast ? null : r.nextPageToken };
};

export const searchAllIssues = async (client: JiraClient, site: string, jql: string, limit = 500): Promise<JiraIssue[]> => {
  const out: JiraIssue[] = [];
  let next: string | null = null;
  do {
    const page: JiraPage = await searchIssues(client, site, jql, next);
    out.push(...page.issues);
    next = page.next;
  } while (next && out.length < limit);
  return out;
};

export const transitionByName = async (client: JiraClient, key: string, to: string): Promise<string> => {
  const want = to.trim().toLowerCase();
  const all = await client.transitions(key);
  const t = all.find((x) => x.name.toLowerCase() === want || x.to.name.toLowerCase() === want);
  if (!t) throw new StoreError(`no transition to "${to}" from the current status of ${key}; available: ${all.map((x) => x.to.name).join(", ") || "none"}`);
  await client.transition(key, t.id);
  return t.to.name;
};

export interface JiraSession { client: JiraClient; site: string }

export const jiraSession = async (connector: JiraConnector, project: Project): Promise<JiraSession> => {
  const status = await connector.status(project.id);
  if (!status.connected || !status.site_url) throw new StoreError(`Jira is not connected for ${project.name}; connect it under project settings`);
  return { client: await connector.client(project.id), site: status.site_url };
};

export function jiraTask(issue: JiraIssue, opts: JiraImportOptions = {}): CreateInput {
  const meta = [`Type: ${issue.type}`, issue.priority && `Priority: ${issue.priority}`, issue.labels.length && `Labels: ${issue.labels.join(", ")}`, issue.sprint && `Sprint: ${issue.sprint}`, `Status at import: ${issue.status}`].filter(Boolean).join(" · ");
  const body = issue.description.trim();
  const hooks: TaskHook[] = opts.comment ? [{ on: "done", action: "comment_jira", ...(opts.transition?.trim() ? { args: { transition: opts.transition.trim() } } : {}) }] : [];
  return {
    title: `${issue.key} ${issue.summary.trim() || "(no summary)"}`,
    description: `${body ? body + "\n\n" : ""}${meta}\nSource: [${issue.key}](${issue.url})`,
    type: "jira",
    source_id: issue.key,
    source_url: issue.url,
    status: opts.status ?? "backlog",
    ...(hooks.length ? { hooks } : {}),
  };
}

export function importJiraIssues(store: Store, actor: string, project: Project, issues: JiraIssue[], opts: JiraImportOptions = {}): JiraImportResult {
  const imported = store.bySource(project.id, issues.map((i) => i.key));
  const result: JiraImportResult = { created: [], skipped: [] };
  for (const issue of issues) {
    const existing = imported.get(issue.key);
    if (existing) { result.skipped.push({ key: issue.key, task_id: existing.id }); continue; }
    const task = store.create(actor, { ...jiraTask(issue, opts), project: project.id });
    store.addArtifact(actor, task.id, task.source_url!, task.source_id!);
    result.created.push(task);
  }
  return result;
}

export interface JiraListResult { site: string; jql: string; issues: (JiraIssue & { task_id: string | null })[]; next: string | null }

export async function listJiraIssues(store: Store, project: Project, filters: JiraFilters, jql: string, next: string | null, session: JiraSession): Promise<JiraListResult> {
  const query = buildJql(filters, jql);
  const page = await searchIssues(session.client, session.site, query, next);
  const imported = store.bySource(project.id);
  return { site: session.site, jql: query, issues: page.issues.map((i) => ({ ...i, task_id: imported.get(i.key)?.id ?? null })), next: page.next };
}

export interface JiraImportRequest extends JiraFilters, JiraImportOptions { keys?: string[]; jql?: string }

const KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

export async function importFromJira(store: Store, actor: string, project: Project, req: JiraImportRequest, session: () => Promise<JiraSession>): Promise<JiraImportResult & { site: string; jql: string }> {
  const keys = [...new Set((req.keys ?? []).map((k) => k.trim().toUpperCase()).filter(Boolean))];
  const bad = keys.filter((k) => !KEY.test(k));
  if (bad.length) throw new StoreError(`not Jira issue keys: ${bad.join(", ")}`);
  const hasFilter = Boolean(req.jql?.trim() || req.project || req.type || req.status_category || req.assignee || req.sprint || req.labels?.length || req.text);
  if (!keys.length && !hasFilter) throw new StoreError("pass issue keys, a JQL query or at least one filter");
  const jql = keys.length ? `issue in (${keys.join(", ")}) ORDER BY updated DESC` : buildJql(req, req.jql);
  const { client, site } = await session();
  const issues = await searchAllIssues(client, site, jql);
  return { site, jql, ...importJiraIssues(store, actor, project, issues, req) };
}

export const jiraKey = (task: Pick<Task, "type" | "source_id">): string | null => (task.type === "jira" && task.source_id && KEY.test(task.source_id) ? task.source_id : null);

// Jira's GitHub integration links a PR to an issue when the key appears in it; the key is added once, on its own line.
export function withIssueKey(body: string, key: string): string {
  if (new RegExp(`(^|[^A-Z0-9_-])${key.replace(/[-]/g, "\\-")}(?![A-Z0-9_-])`).test(body)) return body;
  const trimmed = body.trimEnd();
  return `${trimmed}${trimmed ? "\n\n" : ""}Jira: ${key}`;
}

export async function commentOnJira(store: Store, connector: JiraConnector, task: Task, text: string, transition?: string): Promise<string> {
  const key = jiraKey(task);
  if (!key) throw new StoreError(`task ${task.id} has no source Jira issue`);
  if (!task.project_id) throw new StoreError(`task ${task.id} has no project`);
  const { client } = await jiraSession(connector, store.getProject(task.project_id));
  await client.addComment(key, text);
  if (!transition?.trim()) return `commented on ${task.source_url}`;
  const to = await transitionByName(client, key, transition);
  return `commented on ${task.source_url} and moved it to ${to}`;
}
