import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { JiraClient, adfToMarkdown, buildJql, commentOnJira, importFromJira, importJiraIssues, jiraConfig, jiraKey, jiraTask, normalizeJiraIssue, withIssueKey, type JiraIssue } from "../src/jira.js";
import { linkPrToIssue } from "../src/issues.js";
import { Store } from "../src/store.js";
import { taskPrompt } from "../src/sessions/prompts.js";
import { IssueLinker } from "../src/watchers/issues.js";
import { HookRunner, type HookDeps } from "../src/hooks/runner.js";

const issue = (key: string, fields: Partial<JiraIssue> = {}): JiraIssue => ({
  key, summary: `Summary ${key}`, description: `Body of ${key}`, type: "Bug", type_icon: null, status: "To Do", status_category: "new", priority: "High",
  assignee: "Ann", reporter: "Bob", labels: [], sprint: null, url: `https://acme.atlassian.net/browse/${key}`, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-02T00:00:00Z", ...fields,
});
const cfg = { url: "https://acme.atlassian.net", email: "me@acme.test", token: "t0k" };
const fetchJson = (handler: (url: string, init: RequestInit) => unknown) => vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  const r = handler(String(url), init ?? {});
  return r instanceof Response ? r : new Response(JSON.stringify(r), { status: 200 });
}) as unknown as typeof fetch;

describe("config", () => {
  it("reads the connection from the environment and never from the store", () => {
    expect(jiraConfig({})).toBeNull();
    expect(jiraConfig({ TT_JIRA_URL: "https://acme.atlassian.net/", TT_JIRA_TOKEN: "x" })).toEqual({ url: "https://acme.atlassian.net", email: null, token: "x" });
    expect(jiraConfig({ TT_JIRA_URL: "https://j.example", TT_JIRA_TOKEN: "x", TT_JIRA_EMAIL: "a@b" })?.email).toBe("a@b");
  });
});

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
  it("searches Jira Cloud with basic auth and follows page tokens", async () => {
    const calls: { url: string; auth: string; body: Record<string, unknown> }[] = [];
    const fetchFn = fetchJson((url, init) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      calls.push({ url, auth: String((init.headers as Record<string, string>).authorization), body });
      return body.nextPageToken ? { issues: [{ key: "APP-2", fields: {} }], isLast: true } : { issues: [{ key: "APP-1", fields: {} }], nextPageToken: "p2", isLast: false };
    });
    const all = await new JiraClient(cfg, fetchFn).searchAll("project = APP");
    expect(all.map((i) => i.key)).toEqual(["APP-1", "APP-2"]);
    expect(calls[0]!.url).toBe("https://acme.atlassian.net/rest/api/3/search/jql");
    expect(calls[0]!.auth).toBe(`Basic ${Buffer.from("me@acme.test:t0k").toString("base64")}`);
    expect(calls[1]!.body.nextPageToken).toBe("p2");
  });

  it("falls back to the v2 search on Data Center and pages by offset", async () => {
    const fetchFn = fetchJson((url, init) => {
      if (url.includes("/rest/api/3/")) return new Response("{}", { status: 404 });
      const { startAt } = JSON.parse(String(init.body)) as { startAt: number };
      return { issues: [{ key: `DC-${startAt + 1}`, fields: {} }], total: 2, startAt };
    });
    const client = new JiraClient({ ...cfg, email: null }, fetchFn);
    const first = await client.search("x", null, 1);
    expect(first).toMatchObject({ issues: [{ key: "DC-1" }], next: "offset:1" });
    expect((await client.search("x", first.next, 1)).next).toBeNull();
    expect((fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => (c[1] as RequestInit).headers)).toContainEqual(expect.objectContaining({ authorization: "Bearer t0k" }));
  });

  it("surfaces Jira's error messages and bad credentials", async () => {
    await expect(new JiraClient(cfg, fetchJson(() => new Response(JSON.stringify({ errorMessages: ["Field 'foo' does not exist"] }), { status: 400 }))).search("foo = 1")).rejects.toThrow("Field 'foo' does not exist");
    await expect(new JiraClient(cfg, fetchJson(() => new Response("{}", { status: 401 }))).search("x")).rejects.toThrow(/rejected the credentials/);
  });

  it("comments and transitions by status name", async () => {
    const posts: { url: string; body: unknown }[] = [];
    const fetchFn = fetchJson((url, init) => {
      if (init.method === "POST") { posts.push({ url, body: JSON.parse(String(init.body)) }); return {}; }
      return { transitions: [{ id: "31", name: "Start", to: { name: "In Progress" } }, { id: "41", name: "Finish", to: { name: "Done" } }] };
    });
    const client = new JiraClient(cfg, fetchFn);
    await client.comment("APP-1", "hi");
    expect(await client.transition("APP-1", "done")).toBe("Done");
    expect(posts).toEqual([
      { url: "https://acme.atlassian.net/rest/api/2/issue/APP-1/comment", body: { body: "hi" } },
      { url: "https://acme.atlassian.net/rest/api/2/issue/APP-1/transitions", body: { transition: { id: "41" } } },
    ]);
    await expect(client.transition("APP-1", "Archived")).rejects.toThrow(/no transition to "Archived".*available: In Progress, Done/);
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
    const client = { searchAll: vi.fn(async (jql: string) => { seen.push(jql); return [issue("APP-5")]; }) } as unknown as JiraClient;
    await expect(importFromJira(s, "human:a", p, {}, client)).rejects.toThrow(/keys, a JQL query or at least one filter/);
    await expect(importFromJira(s, "human:a", p, { keys: ["nope"] }, client)).rejects.toThrow(/not Jira issue keys: NOPE/);
    expect((await importFromJira(s, "human:a", p, { keys: ["app-5", "APP-5"] }, client)).created).toHaveLength(1);
    expect((await importFromJira(s, "human:a", p, { project: "APP", jql: "labels = ui" }, client)).skipped).toEqual([{ key: "APP-5", task_id: expect.any(String) }]);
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
    const comment = vi.fn(async () => {});
    const transition = vi.fn(async () => "Done");
    const client = { comment, transition } as unknown as JiraClient;
    const commentJira = vi.fn<HookDeps["commentJira"]>((task, text, to) => commentOnJira(task, text, to, client));
    const deps: HookDeps = { moveTask: vi.fn(), messageAgent: vi.fn(), launchTask: vi.fn(), runShell: vi.fn(), postChat: vi.fn(), commentIssue: vi.fn(), commentJira, fetch: vi.fn() };
    const runner = new HookRunner(s, deps);
    s.addArtifact("agent:x", t!.id, "https://github.com/o/r/pull/50");
    s.setStatus("human:a", t!.id, "done");
    await Promise.all(runner.tick());
    expect(comment).toHaveBeenCalledWith("APP-5", "Done in https://github.com/o/r/pull/50");
    expect(transition).toHaveBeenCalledWith("APP-5", "Done");
    expect(s.events(t!.id).filter((e) => e.kind === "hook").map((e) => e.body)).toEqual(["on done: comment on the Jira issue and move it to Done · commented on https://acme.atlassian.net/browse/APP-5 and moved it to Done"]);
    const plain = s.create("human:a", { title: "plain", project: p.id, hooks: [{ on: "done", action: "comment_jira", args: { message: "custom" } }] });
    s.setStatus("human:a", plain.id, "done");
    await Promise.all(runner.tick());
    expect(s.events(plain.id).filter((e) => e.kind === "hook").map((e) => e.body)).toEqual([`on done: comment on the Jira issue · failed: task ${plain.id} has no source Jira issue`]);
    expect(comment).toHaveBeenCalledTimes(1);
    s.close();
  });
});
