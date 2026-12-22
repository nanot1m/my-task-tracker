import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { adfToMarkdown, buildJql, commentOnJira, importFromJira, importJiraIssues, jiraKey, jiraSession, jiraTask, normalizeJiraIssue, searchAllIssues, searchIssues, transitionByName, withIssueKey, type JiraIssue, type JiraSession } from "../src/jira-import.js";
import { JiraClient } from "../src/jira/client.js";
import type { JiraConnector } from "../src/jira/connector.js";
import { linkPrToIssue } from "../src/issues.js";
import { Store } from "../src/store.js";
import { taskPrompt } from "../src/sessions/prompts.js";
import { IssueLinker } from "../src/watchers/issues.js";
import { HookRunner, type HookDeps } from "../src/hooks/runner.js";

const issue = (key: string, fields: Partial<JiraIssue> = {}): JiraIssue => ({
  key, summary: `Summary ${key}`, description: `Body of ${key}`, type: "Bug", type_icon: null, status: "To Do", status_category: "new", priority: "High",
  assignee: "Ann", reporter: "Bob", labels: [], sprint: null, url: `https://acme.atlassian.net/browse/${key}`, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-02T00:00:00Z", ...fields,
});
const SITE = "https://acme.atlassian.net";
const fakeClient = (handler: (url: string, init: RequestInit) => unknown) => {
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const r = handler(String(url), init ?? {});
    return r instanceof Response ? r : new Response(JSON.stringify(r), { status: 200 });
  }) as unknown as typeof fetch;
  return new JiraClient({ cloudId: "c1", token: async () => "tok", refresh: async () => "tok" }, { fetch: fetchFn, maxRetries: 0 });
};
const connector = (status: { connected: boolean; site_url?: string }, client?: JiraClient) => ({ status: async () => status, client: async () => client }) as unknown as JiraConnector;

describe("JQL", () => {
  it("turns quick filters into clauses and keeps the free query's own ordering", () => {
    expect(buildJql()).toBe("ORDER BY updated DESC");
    expect(buildJql({ project: "APP", type: "Bug", status_category: "indeterminate", assignee: "me", sprint: "open", labels: ["ui", 'a"b'], text: "login" }))
      .toBe('project = "APP" AND issuetype = "Bug" AND statusCategory = "In Progress" AND assignee = currentUser() AND sprint in openSprints() AND labels = "ui" AND labels = "a\\"b" AND text ~ "login" ORDER BY updated DESC');
    expect(buildJql({ assignee: "none", sprint: "none" })).toBe("assignee is EMPTY AND sprint is EMPTY ORDER BY updated DESC");
    expect(buildJql({ assignee: "ann", sprint: "Sprint 4" }, "priority = High order by created asc")).toBe('assignee = "ann" AND sprint = "Sprint 4" AND (priority = High) order by created asc');
    expect(buildJql({}, "project = APP")).toBe("project = APP ORDER BY updated DESC");
  });
});

describe("mapping", () => {
  it("renders Atlassian Document Format as markdown and keeps wiki text", () => {
    const adf = { type: "doc", content: [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Steps" }] },
      { type: "paragraph", content: [{ type: "text", text: "Open ", marks: [{ type: "strong" }] }, { type: "text", text: "settings", marks: [{ type: "link", attrs: { href: "https://x" } }] }, { type: "mention", attrs: { text: "@ann" } }] },
      { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }] }, { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "two" }] }, { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "nested" }] }] }] }] }] },
      { type: "orderedList", attrs: { order: 3 }, content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "third" }] }] }] },
      { type: "codeBlock", attrs: { language: "ts" }, content: [{ type: "text", text: "let x = 1;" }] },
      { type: "panel", content: [{ type: "paragraph", content: [{ type: "text", text: "note", marks: [{ type: "code" }] }] }] },
      { type: "table", content: [{ type: "tableRow", content: [{ type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "a" }] }] }, { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "b" }] }] }] }, { type: "tableRow", content: [{ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "1" }] }] }, { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "2" }] }] }] }] },
      { type: "rule" },
      { type: "mediaSingle", content: [{ type: "media", attrs: { alt: "shot.png" } }] },
    ] };
    expect(adfToMarkdown(adf)).toBe([
      "## Steps", "", "**Open **[settings](https://x)@ann", "", "- one\n- two\n  - nested", "", "3. third", "", "```ts\nlet x = 1;\n```", "", "> `note`", "",
      "| a | b |\n| --- | --- |\n| 1 | 2 |", "", "---", "", "[attachment: shot.png]",
    ].join("\n"));
    expect(adfToMarkdown("h1. Wiki\n")).toBe("h1. Wiki");
    expect(adfToMarkdown(null)).toBe("");
  });

  it("normalizes a search hit including the sprint custom field", () => {
    const raw = { key: "APP-7", fields: {
      summary: "Crash", description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "boom" }] }] },
      issuetype: { name: "Bug", iconUrl: "https://i/bug.svg" }, status: { name: "In Review", statusCategory: { key: "indeterminate" } }, priority: { name: "High" },
      assignee: { displayName: "Ann" }, reporter: null, labels: ["ui"], created: "c", updated: "u",
      customfield_10020: [{ id: 1, name: "Sprint 3", state: "closed" }, { id: 2, name: "Sprint 4", state: "active" }],
    } };
    expect(normalizeJiraIssue(raw, "https://acme.atlassian.net")).toEqual({
      key: "APP-7", summary: "Crash", description: "boom", type: "Bug", type_icon: "https://i/bug.svg", status: "In Review", status_category: "indeterminate", priority: "High",
      assignee: "Ann", reporter: null, labels: ["ui"], sprint: "Sprint 4", url: "https://acme.atlassian.net/browse/APP-7", created_at: "c", updated_at: "u",
    });
    expect(normalizeJiraIssue({ key: "X-1", fields: {} }, "https://j").status_category).toBe("new");
  });

  it("maps an issue to a jira-typed task keeping priority and labels in the description", () => {
    const input = jiraTask(issue("APP-12", { summary: " Crash on save ", description: "Steps\n\n1. save", labels: ["ui", "p1"], sprint: "Sprint 4" }), { comment: true, transition: "Done", status: "todo" });
    expect(input).toEqual({
      title: "APP-12 Crash on save", type: "jira", source_id: "APP-12", source_url: "https://acme.atlassian.net/browse/APP-12", status: "todo",
      description: "Steps\n\n1. save\n\nType: Bug · Priority: High · Labels: ui, p1 · Sprint: Sprint 4 · Status at import: To Do\nSource: [APP-12](https://acme.atlassian.net/browse/APP-12)",
      hooks: [{ on: "done", action: "comment_jira", args: { transition: "Done" } }],
    });
    expect(jiraTask(issue("APP-3", { summary: "", description: "", priority: null })).description).toBe("Type: Bug · Status at import: To Do\nSource: [APP-3](https://acme.atlassian.net/browse/APP-3)");
    expect(jiraTask(issue("APP-3"), { comment: true }).hooks).toEqual([{ on: "done", action: "comment_jira" }]);
    expect(jiraTask(issue("APP-3")).hooks).toBeUndefined();
    expect(jiraKey({ type: "jira", source_id: "APP-3" })).toBe("APP-3");
    expect(jiraKey({ type: "issue", source_id: "o/r#3" })).toBeNull();
  });
});

describe("client", () => {
  it("searches through the connector client with the import fields and follows page tokens", async () => {
    const bodies: Record<string, unknown>[] = [];
    const client = fakeClient((url, init) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      bodies.push(body);
      expect(url).toBe("https://api.atlassian.com/ex/jira/c1/rest/api/3/search/jql");
      return body.nextPageToken ? { issues: [{ key: "APP-2", fields: {} }], isLast: true } : { issues: [{ key: "APP-1", fields: {} }], nextPageToken: "p2", isLast: false };
    });
    const first = await searchIssues(client, SITE, "project = APP");
    expect(first).toMatchObject({ issues: [{ key: "APP-1", url: `${SITE}/browse/APP-1` }], next: "p2" });
    expect((await searchAllIssues(client, SITE, "project = APP")).map((i) => i.key)).toEqual(["APP-1", "APP-2"]);
    expect(bodies[0]!.fields).toContain("description");
    expect(bodies.at(-1)!.nextPageToken).toBe("p2");
  });

  it("transitions by status name and lists the alternatives when none matches", async () => {
    const posts: unknown[] = [];
    const client = fakeClient((url, init) => {
      if (init.method === "POST") { posts.push(JSON.parse(String(init.body))); return new Response(null, { status: 204 }); }
      return { transitions: [{ id: "31", name: "Start", to: { id: "2", name: "In Progress" } }, { id: "41", name: "Finish", to: { id: "3", name: "Done" } }] };
    });
    expect(await transitionByName(client, "APP-1", "done")).toBe("Done");
    expect(posts).toEqual([{ transition: { id: "41" } }]);
    await expect(transitionByName(client, "APP-1", "Archived")).rejects.toThrow(/no transition to "Archived".*available: In Progress, Done/);
  });

  it("refuses to search a project that is not connected", async () => {
    const s = new Store(":memory:");
    const p = s.addProject("app", tmpdir());
    await expect(jiraSession(connector({ connected: false }), p)).rejects.toThrow(/not connected for app; connect it under project settings/);
    expect((await jiraSession(connector({ connected: true, site_url: SITE }, fakeClient(() => ({}))), p)).site).toBe(SITE);
    s.close();
  });
});

describe("import", () => {
  it("creates tasks once and reports re-imports as skipped", () => {
    const s = new Store(":memory:");
    const p = s.addProject("app", tmpdir());
    const first = importJiraIssues(s, "human:a", p, [issue("APP-1"), issue("APP-2")], { comment: true });
    expect(first.created.map((t) => [t.type, t.source_id, t.title, t.status, t.assignee])).toEqual([["jira", "APP-1", "APP-1 Summary APP-1", "backlog", null], ["jira", "APP-2", "APP-2 Summary APP-2", "backlog", null]]);
    expect(s.artifacts(first.created[0]!.id)).toMatchObject([{ label: "APP-1", url: "https://acme.atlassian.net/browse/APP-1" }]);
    const again = importJiraIssues(s, "human:a", p, [issue("APP-2"), issue("APP-3")], { status: "todo" });
    expect(again.skipped).toEqual([{ key: "APP-2", task_id: first.created[1]!.id }]);
    expect(again.created.map((t) => [t.source_id, t.status])).toEqual([["APP-3", "todo"]]);
    expect(() => s.create("human:a", { title: "dup", project: p.id, type: "jira", source_id: "APP-1" })).toThrow(/already imported/);
    s.close();
  });

  it("imports by keys or by query and refuses an unbounded import", async () => {
    const s = new Store(":memory:");
    const p = s.addProject("app", tmpdir());
    const seen: string[] = [];
    const client = fakeClient((_url, init) => { seen.push((JSON.parse(String(init.body)) as { jql: string }).jql); return { issues: [{ key: "APP-5", fields: { summary: "Five" } }], isLast: true }; });
    const session = async (): Promise<JiraSession> => ({ client, site: SITE });
    await expect(importFromJira(s, "human:a", p, {}, session)).rejects.toThrow(/keys, a JQL query or at least one filter/);
    await expect(importFromJira(s, "human:a", p, { keys: ["nope"] }, session)).rejects.toThrow(/not Jira issue keys: NOPE/);
    expect((await importFromJira(s, "human:a", p, { keys: ["app-5", "APP-5"] }, session)).created.map((t) => t.title)).toEqual(["APP-5 Five"]);
    expect((await importFromJira(s, "human:a", p, { project: "APP", jql: "labels = ui" }, session)).skipped).toEqual([{ key: "APP-5", task_id: expect.any(String) }]);
    expect(seen).toEqual(["issue in (APP-5) ORDER BY updated DESC", 'project = "APP" AND (labels = ui) ORDER BY updated DESC']);
    s.close();
  });

  it("tells the agent about the Jira issue and the key for the PR", () => {
    const s = new Store(":memory:");
    const p = s.addProject("app", tmpdir());
    const [t] = importJiraIssues(s, "human:a", p, [issue("APP-9")]).created;
    const prompt = taskPrompt(t!, "agent:x", "task/abc", false);
    expect(prompt).toContain("imported from Jira issue APP-9 (https://acme.atlassian.net/browse/APP-9)");
    expect(prompt).toContain("Put the key APP-9 in the PR title and the PR body");
    s.close();
  });
});

describe("PR linking", () => {
  it("adds the key to a PR body once", () => {
    expect(withIssueKey("", "APP-12")).toBe("Jira: APP-12");
    expect(withIssueKey("Summary\n", "APP-12")).toBe("Summary\n\nJira: APP-12");
    for (const body of ["Fixes APP-12", "[APP-12] thing", "https://acme.atlassian.net/browse/APP-12", "APP-12: title"]) expect(withIssueKey(body, "APP-12")).toBe(body);
    expect(withIssueKey("See APP-120 and XAPP-12", "APP-12")).toBe("See APP-120 and XAPP-12\n\nJira: APP-12");
  });

  it("the linker handles jira tasks through the same path as issues", async () => {
    const s = new Store(":memory:");
    const p = s.addProject("app", tmpdir());
    const [t] = importJiraIssues(s, "human:a", p, [issue("APP-5")]).created;
    s.addArtifact("agent:x", t!.id, "https://github.com/o/r/pull/50");
    const link = vi.fn(async () => true);
    await new IssueLinker(s, () => {}, link).tick();
    expect(link).toHaveBeenCalledWith(tmpdir(), "https://github.com/o/r/pull/50", expect.objectContaining({ id: t!.id, type: "jira" }));
    expect(await linkPrToIssue("/nowhere", "https://github.com/o/r/pull/1", s.create("human:a", { title: "plain" }))).toBe(false);
    s.close();
  });
});

describe("comment_jira hook", () => {
  it("comments with the PR link and transitions when asked", async () => {
    const s = new Store(":memory:");
    const p = s.addProject("app", tmpdir());
    const [t] = importJiraIssues(s, "human:a", p, [issue("APP-5")], { comment: true, transition: "Done" }).created;
    const posts: { url: string; body: unknown }[] = [];
    const client = fakeClient((url, init) => {
      if (init.method === "POST") { posts.push({ url: url.slice(url.indexOf("/issue/")), body: JSON.parse(String(init.body)) }); return url.endsWith("/comment") ? { id: "c1" } : new Response(null, { status: 204 }); }
      return { transitions: [{ id: "41", name: "Finish", to: { id: "3", name: "Done" } }] };
    });
    const commentJira = vi.fn<HookDeps["commentJira"]>((task, text, to) => commentOnJira(s, connector({ connected: true, site_url: SITE }, client), task, text, to));
    const deps: HookDeps = { moveTask: vi.fn(), messageAgent: vi.fn(), launchTask: vi.fn(), runShell: vi.fn(), postChat: vi.fn(), commentIssue: vi.fn(), commentJira, fetch: vi.fn() };
    const runner = new HookRunner(s, deps);
    s.addArtifact("agent:x", t!.id, "https://github.com/o/r/pull/50");
    s.setStatus("human:a", t!.id, "done");
    await Promise.all(runner.tick());
    expect(posts).toEqual([
      { url: "/issue/APP-5/comment", body: { body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "Done in https://github.com/o/r/pull/50" }] }] } } },
      { url: "/issue/APP-5/transitions", body: { transition: { id: "41" } } },
    ]);
    expect(s.events(t!.id).filter((e) => e.kind === "hook").map((e) => e.body)).toEqual(["on done: comment on the Jira issue and move it to Done · commented on https://acme.atlassian.net/browse/APP-5 and moved it to Done"]);
    const plain = s.create("human:a", { title: "plain", project: p.id, hooks: [{ on: "done", action: "comment_jira", args: { message: "custom" } }] });
    s.setStatus("human:a", plain.id, "done");
    await Promise.all(runner.tick());
    expect(s.events(plain.id).filter((e) => e.kind === "hook").map((e) => e.body)).toEqual([`on done: comment on the Jira issue · failed: task ${plain.id} has no source Jira issue`]);
    expect(posts).toHaveLength(2);
    s.close();
  });
});
