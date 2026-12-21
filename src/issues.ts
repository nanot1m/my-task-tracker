import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { repoSlug } from "./git.js";
import { StoreError, type CreateInput, type InitialStatus, type Project, type Task } from "./store.js";
import type { Store } from "./store.js";
import type { TaskHook } from "./hooks.js";

const run = promisify(execFile);

export type IssueState = "open" | "closed" | "all";

export interface Issue {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  url: string;
  author: string;
  labels: string[];
  assignees: string[];
  milestone: string | null;
  created_at: string;
  updated_at: string;
}

export interface IssueFilter {
  text?: string;
  labels?: string[];
  assignee?: string;
  milestone?: string;
  state?: IssueState;
}

export interface ImportOptions { status?: InitialStatus; comment?: boolean }
export interface ImportResult { created: Task[]; skipped: { number: number; task_id: string }[] }

export const sourceId = (slug: string, number: number) => `${slug}#${number}`;
export const issueUrl = (slug: string, number: number) => `https://github.com/${slug}/issues/${number}`;

const PR_FIELDS = "number,title,body,state,url,author,labels,assignees,milestone,createdAt,updatedAt";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const name = (v: unknown) => (typeof v === "object" && v !== null ? str((v as { login?: unknown; name?: unknown; title?: unknown }).login ?? (v as { name?: unknown }).name ?? (v as { title?: unknown }).title) : str(v));

// Accepts both `gh issue list --json` and REST (`gh api`) shapes so either source maps the same way.
export function normalizeIssue(raw: Record<string, unknown>): Issue {
  const labels = Array.isArray(raw.labels) ? raw.labels.map(name).filter(Boolean) : [];
  const assignees = Array.isArray(raw.assignees) ? raw.assignees.map(name).filter(Boolean) : [];
  const milestone = raw.milestone ? name(raw.milestone) || null : null;
  return {
    number: Number(raw.number),
    title: str(raw.title),
    body: str(raw.body),
    state: str(raw.state).toLowerCase() === "closed" ? "closed" : "open",
    url: str(raw.url ?? raw.html_url),
    author: name(raw.author ?? raw.user),
    labels,
    assignees,
    milestone,
    created_at: str(raw.createdAt ?? raw.created_at),
    updated_at: str(raw.updatedAt ?? raw.updated_at),
  };
}

const gh = async (args: string[], cwd: string): Promise<string> => {
  try {
    return (await run("gh", args, { cwd, timeout: 60_000, maxBuffer: 64 << 20 })).stdout;
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { stderr?: string; stdout?: string };
    if (err.code === "ENOENT") throw new StoreError("gh is not installed");
    throw new StoreError((err.stderr?.trim() || err.stdout?.trim() || String(e)).split("\n").filter(Boolean).at(-1) ?? "gh failed");
  }
};

const PAGE = 100;

// Pages through `gh issue list` by narrowing on `updated` so repositories above one page still import fully.
export async function fetchIssues(cwd: string, slug: string, state: IssueState = "open", filter: Pick<IssueFilter, "labels" | "assignee" | "milestone"> = {}): Promise<Issue[]> {
  const base = ["issue", "list", "--repo", slug, "--state", state, "--limit", String(PAGE), "--json", PR_FIELDS];
  for (const l of filter.labels ?? []) base.push("--label", l);
  if (filter.assignee) base.push("--assignee", filter.assignee);
  if (filter.milestone) base.push("--milestone", filter.milestone);
  const out = new Map<number, Issue>();
  let before: string | null = null;
  for (;;) {
    const args: string[] = [...base, "--search", before ? `sort:updated-desc updated:<${before}` : "sort:updated-desc"];
    const page: Issue[] = (JSON.parse((await gh(args, cwd)) || "[]") as Record<string, unknown>[]).map(normalizeIssue);
    for (const i of page) out.set(i.number, i);
    const last = page.at(-1);
    if (page.length < PAGE || !last?.updated_at || last.updated_at === before) break;
    before = last.updated_at;
  }
  return [...out.values()];
}

export async function fetchIssue(cwd: string, slug: string, number: number): Promise<Issue> {
  return normalizeIssue(JSON.parse(await gh(["issue", "view", String(number), "--repo", slug, "--json", PR_FIELDS], cwd)) as Record<string, unknown>);
}

export function filterIssues(issues: Issue[], f: IssueFilter, imported?: Map<string, Task>, slug?: string): Issue[] {
  const needle = f.text?.trim().replace(/^#/, "").toLowerCase() ?? "";
  const labels = (f.labels ?? []).map((l) => l.toLowerCase());
  return issues.filter((i) =>
    (!f.state || f.state === "all" || i.state === f.state) &&
    (!needle || String(i.number) === needle || i.title.toLowerCase().includes(needle) || i.body.toLowerCase().includes(needle)) &&
    labels.every((l) => i.labels.some((x) => x.toLowerCase() === l)) &&
    (!f.assignee || i.assignees.some((a) => a.toLowerCase() === f.assignee!.toLowerCase())) &&
    (!f.milestone || i.milestone?.toLowerCase() === f.milestone.toLowerCase()) &&
    (!imported || !slug || !imported.has(sourceId(slug, i.number))));
}

export function issueTask(issue: Issue, slug: string, opts: ImportOptions = {}): CreateInput {
  const id = sourceId(slug, issue.number);
  const url = issue.url || issueUrl(slug, issue.number);
  const body = issue.body.trim();
  const hooks: TaskHook[] = opts.comment ? [{ on: "done", action: "comment_issue" }] : [];
  return {
    title: issue.title.trim() || `Issue #${issue.number}`,
    description: `${body ? body + "\n\n" : ""}Source: [${id}](${url})`,
    type: "issue",
    source_id: id,
    source_url: url,
    status: opts.status ?? "backlog",
    ...(hooks.length ? { hooks } : {}),
  };
}

// Creates one task per issue, skipping those already imported into the project; returns both groups.
export function importIssues(store: Store, actor: string, project: Project, slug: string, issues: Issue[], opts: ImportOptions = {}): ImportResult {
  const imported = store.bySource(project.id, issues.map((i) => sourceId(slug, i.number)));
  const result: ImportResult = { created: [], skipped: [] };
  for (const issue of issues) {
    const existing = imported.get(sourceId(slug, issue.number));
    if (existing) { result.skipped.push({ number: issue.number, task_id: existing.id }); continue; }
    const task = store.create(actor, { ...issueTask(issue, slug, opts), project: project.id });
    store.addArtifact(actor, task.id, task.source_url!, task.source_id!);
    result.created.push(task);
  }
  return result;
}

export const projectSlug = async (project: Project): Promise<string> => {
  const slug = await repoSlug(project.path);
  if (!slug) throw new StoreError(`${project.name} has no GitHub origin remote`);
  return slug;
};

// Lists issues for the modal, marking which are already imported.
export async function listIssues(store: Store, project: Project, state: IssueState = "open"): Promise<{ repo: string; issues: (Issue & { task_id: string | null })[] }> {
  const slug = await projectSlug(project);
  const issues = await fetchIssues(project.path, slug, state);
  const imported = store.bySource(project.id);
  return { repo: slug, issues: issues.map((i) => ({ ...i, task_id: imported.get(sourceId(slug, i.number))?.id ?? null })) };
}

export interface ImportRequest extends IssueFilter, ImportOptions { ids?: number[] }

// Imports by explicit issue numbers, or by filter over the repository's issues when no ids are given.
export async function importFromGitHub(store: Store, actor: string, project: Project, req: ImportRequest): Promise<ImportResult & { repo: string }> {
  const slug = await projectSlug(project);
  const ids = [...new Set((req.ids ?? []).filter((n) => Number.isInteger(n) && n > 0))];
  const issues = ids.length
    ? await Promise.all(ids.map((n) => fetchIssue(project.path, slug, n)))
    : filterIssues(await fetchIssues(project.path, slug, req.state ?? "open", req), req);
  if (!ids.length && !req.text && !req.labels?.length && !req.assignee && !req.milestone) throw new StoreError("pass issue ids or at least one filter");
  return { repo: slug, ...importIssues(store, actor, project, slug, issues, req) };
}

const CLOSES = (number: number) => new RegExp(`\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\s*:?\\s+(?:https://github\\.com/[\\w.-]+/[\\w.-]+/issues/|[\\w.-]+/[\\w.-]+)?#?${number}\\b`, "i");

// Appends a closing keyword for the task's issue unless the PR body already references it.
export function withClosesLine(body: string, number: number): string {
  if (CLOSES(number).test(body)) return body;
  const trimmed = body.trimEnd();
  return `${trimmed}${trimmed ? "\n\n" : ""}Closes #${number}`;
}

export const issueNumber = (task: Pick<Task, "source_id">): number | null => {
  const m = /#(\d+)$/.exec(task.source_id ?? "");
  return m ? Number(m[1]) : null;
};

// Rewrites the PR body on GitHub when it does not yet close the task's issue; returns whether it changed.
export async function linkPrToIssue(cwd: string, prUrl: string, task: Task): Promise<boolean> {
  const number = issueNumber(task);
  if (task.type !== "issue" || number === null) return false;
  const { body } = JSON.parse(await gh(["pr", "view", prUrl, "--json", "body"], cwd)) as { body: string };
  const next = withClosesLine(body ?? "", number);
  if (next === body) return false;
  await gh(["pr", "edit", prUrl, "--body", next], cwd);
  return true;
}

export const commentOnIssue = (cwd: string, issueUrl: string, text: string) => gh(["issue", "comment", issueUrl, "--body", text], cwd).then(() => undefined);
