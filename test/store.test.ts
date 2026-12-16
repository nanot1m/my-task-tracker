import { describe, expect, it } from "vitest";
import { MAX_DEPTH, Store, StoreError } from "../src/store.js";

const human = "human:alice";
const agent = "agent:s1";

describe("Store", () => {
  it("creates tasks with creator and parent", () => {
    const s = new Store(":memory:");
    const goal = s.create(human, { title: "Ship board" });
    const sub = s.create(agent, { title: "Add card component", parent_id: goal.id });
    expect(goal.created_by).toBe(human);
    expect(sub.created_by).toBe(agent);
    expect(sub.parent_id).toBe(goal.id);
    expect(sub.depth).toBe(1);
    expect(s.tree()[0]?.children.map((c) => c.id)).toEqual([sub.id]);
  });

  it("enforces max depth", () => {
    const s = new Store(":memory:");
    let parent = s.create(human, { title: "root" }).id;
    for (let i = 0; i < MAX_DEPTH; i++) parent = s.create(agent, { title: `d${i + 1}`, parent_id: parent }).id;
    expect(() => s.create(agent, { title: "too deep", parent_id: parent })).toThrow(StoreError);
  });

  it("claim, update, done", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x" });
    expect(s.claim(agent, t.id)).toMatchObject({ assignee: agent, status: "in_progress" });
    expect(() => s.claim("agent:s2", t.id)).toThrow(/already assigned/);
    expect(s.update(agent, t.id, "halfway").last_update).toBe("halfway");
    expect(s.setStatus(agent, t.id, "done").status).toBe("done");
    expect(() => s.claim(agent, t.id)).toThrow(/is done/);
    expect(s.events(t.id).map((e) => e.kind)).toEqual(["created", "claimed", "update", "status"]);
  });

  it("release only by assignee", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x" });
    s.claim(agent, t.id);
    expect(() => s.release(human, t.id)).toThrow(/not assigned/);
    expect(s.release(agent, t.id)).toMatchObject({ assignee: null, status: "todo" });
  });

  it("ask_human blocks and shows in inbox", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x" });
    s.claim(agent, t.id);
    s.needsHuman(agent, t.id, "which DB?");
    expect(s.get(t.id).status).toBe("blocked");
    expect(s.openQuestions().map((q) => q.body)).toEqual(["which DB?"]);
    s.setStatus(human, t.id, "in_progress", "use sqlite");
    expect(s.openQuestions()).toEqual([]);
  });

  it("artifacts are logged", () => {
    const s = new Store(":memory:");
    const t = s.create(human, { title: "x" });
    s.addArtifact(agent, t.id, "https://github.com/o/r/pull/1", "PR");
    expect(s.events(t.id).at(-1)).toMatchObject({ kind: "artifact", body: "PR https://github.com/o/r/pull/1" });
  });

  it("rejects empty title and unknown ids", () => {
    const s = new Store(":memory:");
    expect(() => s.create(human, { title: "  " })).toThrow(/title/);
    expect(() => s.get("nope")).toThrow(/not found/);
  });
});
