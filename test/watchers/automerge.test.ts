import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[][] = [];
let pr = { state: "OPEN", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", headRefName: "task/abc", statusCheckRollup: [{ name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }] };
vi.mock("node:child_process", () => ({
  execFile: (cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, out: { stdout: string; stderr: string }) => void) => {
    calls.push([cmd, ...args]);
    cb(null, { stdout: cmd === "gh" && args[1] === "view" ? JSON.stringify(pr) : "", stderr: "" });
  },
}));

const { AutoMerger } = await import("../../src/watchers/automerge.js");
const { Store } = await import("../../src/store.js");

const url = "https://github.com/o/r/pull/7";
const settle = async (m: InstanceType<typeof AutoMerger>) => { while (m["busy"].size) await new Promise((r) => setTimeout(r, 5)); };
const merged = (calls: string[][]) => calls.filter((c) => c[0] === "gh" && c[1] === "pr" && c[2] === "merge").length;

describe("per-task auto-merge", () => {
  let s: InstanceType<typeof Store>;
  beforeEach(() => { s = new Store(":memory:"); calls.length = 0; });
  afterEach(() => s.close());

  it("copies the project toggle into new tasks and lets the task value win", () => {
    const p = s.addProject("p", "/tmp/p");
    const inherited = s.create("human:a", { title: "legacy" });
    s["db"].prepare("UPDATE tasks SET auto_merge = NULL WHERE id = ?").run(inherited.id);
    expect(s.get(inherited.id).auto_merge).toBeNull();
    expect(s.autoMerge(s.get(inherited.id))).toBe(false);

    s.setAutoMerge(p.id, true);
    expect(s.autoMerge(s.get(inherited.id))).toBe(true);
    const copied = s.create("human:a", { title: "new" });
    expect(copied.auto_merge).toBe(true);
    const off = s.create("human:a", { title: "opt out", auto_merge: false });
    expect(off.auto_merge).toBe(false);
    expect(s.autoMerge(off)).toBe(false);

    s.setAutoMerge(p.id, false);
    expect(s.autoMerge(s.get(copied.id))).toBe(true);
    expect(s.autoMerge(s.get(inherited.id))).toBe(false);
    expect(s.autoMerge(s.create("human:a", { title: "opt in", auto_merge: true }))).toBe(true);

    expect(s.setTaskAutoMerge("human:a", inherited.id, true).auto_merge).toBe(true);
    expect(s.events(inherited.id).at(-1)).toMatchObject({ kind: "update", body: "auto-merge on" });
    expect(s.board().find((t) => t.id === inherited.id)?.auto_merge_effective).toBe(true);
    expect(s.board().find((t) => t.id === off.id)?.auto_merge_effective).toBe(false);
  });

  it("merges only tasks whose checkbox is on, regardless of the project toggle", async () => {
    const p = s.addProject("p", "/tmp/p");
    s.setAutoMerge(p.id, true);
    const on = s.create("human:a", { title: "on" });
    const off = s.create("human:a", { title: "off", auto_merge: false });
    s.setAutoMerge(p.id, false);
    for (const t of [on, off]) s.addArtifact("agent:1", t.id, url);
    const merger = new AutoMerger(s, () => {});
    s.setStatus("agent:1", off.id, "done");
    merger.tick();
    await settle(merger);
    expect(merged(calls)).toBe(0);
    expect(s.events(off.id).some((e) => e.kind === "merge")).toBe(false);

    s.setStatus("agent:1", on.id, "done");
    merger.tick();
    await settle(merger);
    expect(merged(calls)).toBe(1);
    expect(s.events(on.id).map((e) => e.body)).toContain(`auto-merged ${url}`);
  });

  it("records the skip reason when checks are not green", async () => {
    s.addProject("p", "/tmp/p");
    const t = s.create("human:a", { title: "red", auto_merge: true });
    s.addArtifact("agent:1", t.id, url);
    pr = { ...pr, statusCheckRollup: [{ name: "ci", status: "COMPLETED", conclusion: "FAILURE" }] };
    const merger = new AutoMerger(s, () => {});
    s.setStatus("agent:1", t.id, "done");
    merger.tick();
    await settle(merger);
    pr = { ...pr, statusCheckRollup: [{ name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }] };
    expect(merged(calls)).toBe(0);
    expect(s.get(t.id).last_update).toBe(`auto-merge skipped: checks failed: ci (${url})`);
  });

  it("reacts to the checkbox while the PR is open", async () => {
    const p = s.addProject("p", "/tmp/p");
    const t = s.create("human:a", { title: "toggle" });
    expect(t.auto_merge).toBe(false);
    s.addArtifact("agent:1", t.id, url);
    const merger = new AutoMerger(s, () => {});

    s.setTaskAutoMerge("human:a", t.id, true);
    merger.tick();
    await settle(merger);
    expect(merged(calls)).toBe(0);

    s.setTaskAutoMerge("human:a", t.id, false);
    s.setStatus("agent:1", t.id, "done");
    merger.tick();
    await settle(merger);
    expect(merged(calls)).toBe(0);
    expect(s.events(t.id).some((e) => e.kind === "merge")).toBe(false);

    s.setTaskAutoMerge("human:a", t.id, true);
    merger.tick();
    await settle(merger);
    expect(merged(calls)).toBe(1);
    expect(s.events(t.id).map((e) => e.body)).toContain(`auto-merged ${url}`);

    const waiting = s.create("human:a", { title: "waiting", auto_merge: true });
    s.addArtifact("agent:1", waiting.id, url);
    s.recordMerge("system", waiting.id, { outcome: "skipped", auto: true, reason: "checks still running: ci", url });
    s.setAutoMerge(p.id, true);
    s.setTaskAutoMerge("human:a", waiting.id, false);
    expect(s.autoMergeCandidates()).toEqual([]);
    merger.poll();
    await settle(merger);
    expect(merged(calls)).toBe(1);
  });

  it("merges a green PR on the next poll without any human or agent event", async () => {
    const p = s.addProject("p", "/tmp/p");
    const t = s.create("human:a", { title: "green", auto_merge: true, project_id: p.id });
    s.addArtifact("agent:1", t.id, url);
    s.setStatus("agent:1", t.id, "in_review");
    pr = { ...pr, reviewDecision: "REVIEW_REQUIRED" };
    const merger = new AutoMerger(s, () => {});
    merger.poll();
    await settle(merger);
    expect(merged(calls)).toBe(1);
    expect(s.get(t.id).status).toBe("done");
    expect(s.events(t.id).map((e) => e.body)).toContain(`auto-merged ${url}`);
    expect(s.events(t.id).some((e) => e.kind === "status" && e.actor.startsWith("human:"))).toBe(false);
  });

  it("names branch protection as the only reason it waits, and records it once", async () => {
    const p = s.addProject("p", "/tmp/p");
    const t = s.create("human:a", { title: "protected", auto_merge: true, project_id: p.id });
    s.addArtifact("agent:1", t.id, url);
    s.setStatus("agent:1", t.id, "in_review");
    pr = { ...pr, mergeStateStatus: "BLOCKED" };
    const merger = new AutoMerger(s, () => {});
    merger.poll(); await settle(merger);
    merger.poll(); await settle(merger);
    pr = { ...pr, mergeStateStatus: "CLEAN" };
    expect(merged(calls)).toBe(0);
    expect(s.get(t.id).last_update).toBe(`auto-merge skipped: blocked by branch protection (GitHub reports blocked) (${url})`);
    expect(s.events(t.id).filter((e) => e.kind === "merge")).toHaveLength(1);
    merger.poll(); await settle(merger);
    expect(merged(calls)).toBe(1);
  });

  it("honours a checkbox ticked in the backlog once the PR is opened", async () => {
    const p = s.addProject("p", "/tmp/p");
    const t = s.create("human:a", { title: "early", project_id: p.id });
    s.setTaskAutoMerge("human:a", t.id, true);
    const merger = new AutoMerger(s, () => {});
    merger.tick(); merger.poll(); await settle(merger);
    expect(merged(calls)).toBe(0);
    s.setStatus("agent:1", t.id, "in_progress");
    s.addArtifact("agent:1", t.id, url);
    s.setStatus("agent:1", t.id, "in_review");
    merger.tick();
    await settle(merger);
    expect(merged(calls)).toBe(1);
    expect(s.get(t.id).status).toBe("done");
  });
});
