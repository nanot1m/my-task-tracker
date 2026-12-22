import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { filterIssues, importIssues, issueNumber, issueTask, linkPrToIssue, normalizeIssue, sourceId, withClosesLine, type Issue } from "../src/issues.js";
import { githubSlug } from "../src/git.js";
import { Store } from "../src/store.js";
import { taskPrompt } from "../src/sessions/prompts.js";
import { IssueLinker, LINKED } from "../src/watchers/issues.js";
import { HookRunner, type HookDeps } from "../src/hooks/runner.js";

const issue = (number: number, fields: Partial<Issue> = {}): Issue => ({
  number, title: `Issue ${number}`, body: `Body of ${number}`, state: "open", url: `https://github.com/o/r/issues/${number}`, author: "ann",
  labels: [], assignees: [], milestone: null, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-02T00:00:00Z", ...fields,
});

describe("mapping", () => {
  it("normalizes gh issue list and REST shapes alike", () => {
    const fromGh = normalizeIssue({ number: 7, title: "T", body: null, state: "OPEN", url: "u", author: { login: "ann" }, labels: [{ name: "bug" }], assignees: [{ login: "bob" }], milestone: { title: "v1" }, createdAt: "c", updatedAt: "d" });
    const fromRest = normalizeIssue({ number: 7, title: "T", body: null, state: "open", html_url: "u", user: { login: "ann" }, labels: [{ name: "bug" }], assignees: [{ login: "bob" }], milestone: { title: "v1" }, created_at: "c", updated_at: "d" });
    expect(fromGh).toEqual({ number: 7, title: "T", body: "", state: "open", url: "u", author: "ann", labels: ["bug"], assignees: ["bob"], milestone: "v1", created_at: "c", updated_at: "d" });
    expect(fromRest).toEqual(fromGh);
    expect(normalizeIssue({ number: 1, state: "CLOSED", milestone: null }).state).toBe("closed");
  });

  it("maps an issue to an issue-typed task with a Source line", () => {
    const input = issueTask(issue(12, { title: "  Crash on save ", body: "Steps\n\n1. save\n" }), "o/r", { comment: true, status: "todo" });
    expect(input).toEqual({
      title: "Crash on save", type: "issue", source_id: "o/r#12", source_url: "https://github.com/o/r/issues/12", status: "todo",
      description: "Steps\n\n1. save\n\nSource: [o/r#12](https://github.com/o/r/issues/12)",
      hooks: [{ on: "done", action: "comment_issue" }],
    });
    expect(issueTask(issue(3, { title: "", body: "" }), "o/r")).toMatchObject({ title: "Issue #3", description: "Source: [o/r#3](https://github.com/o/r/issues/3)", status: "backlog" });
    expect(issueTask(issue(3), "o/r").hooks).toBeUndefined();
  });

  it("reads the GitHub slug from ssh and https remotes", () => {
    expect(githubSlug("git@github.com:acme/app.git\n")).toBe("acme/app");
    expect(githubSlug("https://github.com/acme/app")).toBe("acme/app");
    expect(githubSlug("https://github.com/acme/app.git/")).toBe("acme/app");
    expect(githubSlug("https://gitlab.com/acme/app.git")).toBeNull();
    expect(issueNumber({ source_id: "acme/app#41" })).toBe(41);
    expect(issueNumber({ source_id: null })).toBeNull();
  });
});

describe("filters", () => {
  const all = [
    issue(1, { title: "Login fails", labels: ["bug"], assignees: ["bob"], milestone: "v1" }),
    issue(2, { title: "Dark mode", labels: ["feature", "ui"], state: "closed" }),
    issue(3, { body: "login page is slow", labels: ["bug", "perf"] }),
  ];
  it("intersects text, labels, assignee, milestone and state", () => {
    expect(filterIssues(all, { text: "login" }).map((i) => i.number)).toEqual([1, 3]);
    expect(filterIssues(all, { text: "#2" }).map((i) => i.number)).toEqual([2]);
    expect(filterIssues(all, { labels: ["BUG", "perf"] }).map((i) => i.number)).toEqual([3]);
    expect(filterIssues(all, { assignee: "Bob" }).map((i) => i.number)).toEqual([1]);
    expect(filterIssues(all, { milestone: "v1" }).map((i) => i.number)).toEqual([1]);
    expect(filterIssues(all, { state: "closed" }).map((i) => i.number)).toEqual([2]);
    expect(filterIssues(all, { state: "all" })).toHaveLength(3);
  });
  it("hides already imported issues when asked", () => {
    const s = new Store(":memory:");
    const p = s.addProject("app", tmpdir());
    importIssues(s, "human:a", p, "o/r", [all[0]!]);
    expect(filterIssues(all, {}, s.bySource(p.id), "o/r").map((i) => i.number)).toEqual([2, 3]);
    s.close();
  });
});

describe("import", () => {
  it("creates tasks once and reports re-imports as skipped", () => {
    const s = new Store(":memory:");
    const p = s.addProject("app", tmpdir());
    const first = importIssues(s, "human:a", p, "o/r", [issue(1), issue(2)], { comment: true });
    expect(first.created.map((t) => [t.type, t.source_id, t.status, t.assignee])).toEqual([["issue", "o/r#1", "backlog", null], ["issue", "o/r#2", "backlog", null]]);
    expect(s.artifacts(first.created[0]!.id)).toMatchObject([{ label: "o/r#1", url: "https://github.com/o/r/issues/1" }]);
    expect(first.created[0]!.hooks).toEqual([{ on: "done", action: "comment_issue" }]);
    const again = importIssues(s, "human:a", p, "o/r", [issue(2), issue(3)], { status: "todo" });
    expect(again.skipped).toEqual([{ number: 2, task_id: first.created[1]!.id }]);
    expect(again.created.map((t) => [t.source_id, t.status])).toEqual([["o/r#3", "todo"]]);
    expect(s.bySource(p.id).size).toBe(3);
    expect(() => s.create("human:a", { title: "dup", project: p.id, source_id: sourceId("o/r", 1) })).toThrow(/already imported/);
    s.close();
  });

  it("tells the agent about the source issue and the Closes line", () => {
    const s = new Store(":memory:");
    const p = s.addProject("app", tmpdir());
    const [t] = importIssues(s, "human:a", p, "o/r", [issue(9)]).created;
    const prompt = taskPrompt(t!, "agent:x", "task/abc", false);
    expect(prompt).toContain("imported from GitHub issue https://github.com/o/r/issues/9");
    expect(prompt).toContain('"Closes #9"');
    expect(taskPrompt(s.create("human:a", { title: "plain", project: p.id }), "agent:x", null, false)).not.toContain("Source issue");
    s.close();
  });
});

describe("Closes injection", () => {
  it("appends Closes unless the body already closes the issue", () => {
    expect(withClosesLine("", 12)).toBe("Closes #12");
    expect(withClosesLine("Summary\n", 12)).toBe("Summary\n\nCloses #12");
    for (const body of ["Fixes #12", "closes: #12", "Resolved o/r#12", "Fix https://github.com/o/r/issues/12 now", "fixed #12."])
      expect(withClosesLine(body, 12)).toBe(body);
    expect(withClosesLine("Closes #120", 12)).toBe("Closes #120\n\nCloses #12");
    expect(withClosesLine("See #12", 12)).toBe("See #12\n\nCloses #12");
  });

  it("skips tasks that are not issues without calling gh", async () => {
    const s = new Store(":memory:");
    const t = s.create("human:a", { title: "plain" });
    expect(await linkPrToIssue("/nowhere", "https://github.com/o/r/pull/1", t)).toBe(false);
    s.close();
  });

  it("links each issue PR once and records it on the task", async () => {
    const s = new Store(":memory:");
    const p = s.addProject("app", tmpdir());
    const [t] = importIssues(s, "human:a", p, "o/r", [issue(5)]).created;
    const plain = s.create("human:a", { title: "plain", project: p.id });
    const url = "https://github.com/o/r/pull/50";
    s.addArtifact("agent:x", t!.id, url);
    s.addArtifact("agent:x", plain.id, "https://github.com/o/r/pull/51");
    const link = vi.fn(async () => true);
    const onChange = vi.fn();
    const linker = new IssueLinker(s, onChange, link);
    await linker.tick();
    await linker.tick();
    expect(link).toHaveBeenCalledTimes(1);
    expect(link).toHaveBeenCalledWith(tmpdir(), url, expect.objectContaining({ id: t!.id }));
    expect(s.get(t!.id).last_update).toBe(LINKED(url));
    expect(onChange).toHaveBeenCalledTimes(1);
    const fresh = new IssueLinker(s, onChange, link);
    await fresh.tick();
    expect(link).toHaveBeenCalledTimes(1);
    s.close();
  });
});

describe("comment_issue hook", () => {
  it("comments with the PR link when the task is done", async () => {
    const s = new Store(":memory:");
    const p = s.addProject("app", tmpdir());
    const [t] = importIssues(s, "human:a", p, "o/r", [issue(5)], { comment: true }).created;
    const commentIssue = vi.fn<HookDeps["commentIssue"]>(async () => {});
    const deps: HookDeps = { moveTask: vi.fn(), messageAgent: vi.fn(), launchTask: vi.fn(), runShell: vi.fn(), postChat: vi.fn(), commentIssue, commentJira: vi.fn(), fetch: vi.fn() };
    const runner = new HookRunner(s, deps);
    s.addArtifact("agent:x", t!.id, "https://github.com/o/r/pull/50");
    s.setStatus("human:a", t!.id, "done");
    await Promise.all(runner.tick());
    expect(commentIssue).toHaveBeenCalledWith(expect.objectContaining({ id: t!.id }), "Done in https://github.com/o/r/pull/50");
    expect(s.events(t!.id).filter((e) => e.kind === "hook").map((e) => e.body)).toEqual(["on done: comment on the source issue · commented on https://github.com/o/r/issues/5"]);
    const plain = s.create("human:a", { title: "plain", project: p.id, hooks: [{ on: "done", action: "comment_issue" }] });
    s.setStatus("human:a", plain.id, "done");
    await Promise.all(runner.tick());
    expect(s.events(plain.id).filter((e) => e.kind === "hook").map((e) => e.body)).toEqual([`on done: comment on the source issue · failed: task ${plain.id} has no source issue`]);
    s.close();
  });
});
