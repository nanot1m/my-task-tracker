import { describe, expect, it } from "vitest";
import type { PrInfo } from "../../src/merge.js";
import { summarizePr } from "../../src/watchers/prstatus.js";
import { Store } from "../../src/store.js";

const ready: PrInfo = { state: "OPEN", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED", headRefName: "task/abc", statusCheckRollup: [{ name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }] };

describe("summarizePr", () => {
  it("summarizes a green approved PR", () => {
    expect(summarizePr(ready)).toEqual({ state: "open", checks: { state: "passing", total: 1, pending: 0, failed: 0 }, review: "approved", mergeability: "clean", base_oid: null, created_at: null, error: null });
  });
  it("counts failing and pending checks", () => {
    const checks = [{ name: "a", status: "COMPLETED", conclusion: "FAILURE" }, { name: "b", status: "IN_PROGRESS", conclusion: null }, { context: "c", state: "SUCCESS" }];
    expect(summarizePr({ ...ready, statusCheckRollup: checks }).checks).toEqual({ state: "failing", total: 3, pending: 1, failed: 1 });
    expect(summarizePr({ ...ready, statusCheckRollup: checks.slice(1) }).checks.state).toBe("pending");
    expect(summarizePr({ ...ready, statusCheckRollup: null }).checks).toEqual({ state: "none", total: 0, pending: 0, failed: 0 });
  });
  it("maps state, review and mergeability", () => {
    expect(summarizePr({ ...ready, isDraft: true }).state).toBe("draft");
    expect(summarizePr({ ...ready, state: "MERGED" }).state).toBe("merged");
    expect(summarizePr({ ...ready, state: "CLOSED" }).state).toBe("closed");
    expect(summarizePr({ ...ready, reviewDecision: "CHANGES_REQUESTED" }).review).toBe("changes_requested");
    expect(summarizePr({ ...ready, reviewDecision: "REVIEW_REQUIRED" }).review).toBe("review_required");
    expect(summarizePr({ ...ready, reviewDecision: "" }).review).toBe("none");
    expect(summarizePr({ ...ready, mergeable: "CONFLICTING" }).mergeability).toBe("conflicts");
    expect(summarizePr({ ...ready, mergeable: "UNKNOWN" }).mergeability).toBe("unknown");
    expect(summarizePr({ ...ready, mergeStateStatus: "BLOCKED" }).mergeability).toBe("blocked");
  });
});

it("prefers the live base branch head over the PR's pinned baseRefOid", () => {
  expect(summarizePr({ ...ready, baseRefOid: "f67852f" }).base_oid).toBe("f67852f");
  expect(summarizePr({ ...ready, baseRefOid: "f67852f" }, "a9f149c").base_oid).toBe("a9f149c");
});

it("records returning conflicts on in-review tasks only", () => {
  const s = new Store(":memory:");
  const review = s.create("human:a", { title: "r" });
  const done = s.create("human:a", { title: "d" });
  const url = "https://github.com/o/r/pull/8";
  s.addArtifact("agent:1", review.id, url);
  s.addArtifact("agent:1", done.id, "https://github.com/o/r/pull/9");
  s.setStatus("human:a", done.id, "done");
  const conflicts = { ...summarizePr(ready, "abc"), mergeability: "conflicts" as const };
  s.putPrStatus(url, conflicts);
  s.putPrStatus("https://github.com/o/r/pull/9", conflicts);
  expect(s.events(review.id).filter((e) => e.kind === "conflict")).toEqual([]);
  s.putPrStatus(url, summarizePr(ready, "abc"));
  s.putPrStatus(url, conflicts);
  s.putPrStatus("https://github.com/o/r/pull/9", summarizePr(ready, "abc"));
  s.putPrStatus("https://github.com/o/r/pull/9", conflicts);
  expect(s.events(review.id).filter((e) => e.kind === "conflict").map((e) => e.body)).toEqual([`conflicts returned (base abc) ${url}`]);
  expect(s.events(done.id).filter((e) => e.kind === "conflict")).toEqual([]);
  s.close();
});

describe("pr status cache", () => {
  it("stores status per PR and exposes it on board artifacts", () => {
    const s = new Store(":memory:");
    const t = s.create("human:a", { title: "x" });
    const url = "https://github.com/o/r/pull/7";
    s.addArtifact("agent:1", t.id, url, "PR");
    s.addArtifact("agent:1", t.id, "https://example.com/doc");
    expect(s.pullRequests().map((p) => [p.url, p.task.id])).toEqual([[url, t.id]]);
    expect(s.board()[0]?.artifacts.map((a) => a.pr)).toEqual([null, null]);
    const status = summarizePr(ready);
    s.putPrStatus(url + "/", status);
    s.putPrStatus(url, { ...status, state: "merged" });
    const arts = s.board()[0]!.artifacts;
    expect(arts[0]?.pr).toMatchObject({ state: "merged", review: "approved" });
    expect(arts[0]?.pr?.fetched_at).toBeTruthy();
    expect(arts[1]?.pr).toBeNull();
    expect(s.prStatuses().size).toBe(1);
  });
});

it.each(["open", "closed"] as const)("keeps the %s PR when a human finishes review", (state) => {
  const s = new Store(":memory:");
  const { id } = s.create("human:a", { title: "Review" });
  const url = "https://github.com/o/r/pull/79299";
  s.addArtifact("agent:1", id, url);
  s.putPrStatus(url, { ...summarizePr(ready), state });
  expect(s.get(id).status).toBe("in_review");
  s.setStatus("human:a", id, "done", "Marked Done manually, PR unchanged");
  expect(s.board()[0]).toMatchObject({ status: "done", merge: null, artifacts: [{ url, pr: { state } }] });
  s.close();
});
