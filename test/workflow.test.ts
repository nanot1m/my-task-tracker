import { describe, expect, it } from "vitest";
import { Store } from "../src/store.js";
import { WORKFLOW_TEMPLATES, validateWorkflow, workflowErrors, type WorkflowDocument } from "../src/workflow.js";

const human = "human:alice";
const simple = (): WorkflowDocument => structuredClone(WORKFLOW_TEMPLATES[0]!.document);

const setup = () => {
  const s = new Store(":memory:");
  const project = s.addProject("app", "/tmp/app");
  return { s, project };
};

describe("workflowErrors", () => {
  it("accepts every built-in template", () => {
    expect(WORKFLOW_TEMPLATES.map((t) => t.name)).toEqual(["simple", "plan-first", "tdd-loop"]);
    for (const t of WORKFLOW_TEMPLATES) expect(workflowErrors(t.document)).toEqual([]);
  });

  it("rejects malformed documents", () => {
    expect(workflowErrors(null)).toEqual(["workflow document must be an object"]);
    expect(workflowErrors({ nodes: "x" })).toEqual(["nodes must be an array"]);
    expect(workflowErrors({ nodes: [], edges: [] })).toEqual(["workflow needs at least one node", "entry must name a node"]);
    expect(workflowErrors({ entry: "a", nodes: [{ id: "a", type: "nope" }], edges: [] })).toEqual([expect.stringMatching(/type must be one of/)]);
    expect(workflowErrors({ entry: "a", nodes: [{ id: "a", type: "plan" }, { id: "a", type: "test" }], edges: [] })).toEqual(["duplicate node id a"]);
  });

  it("requires an entry node from which every node is reachable", () => {
    const doc = simple();
    doc.entry = "missing";
    expect(workflowErrors(doc)).toContain("entry missing is not a node");
    const loopBack = simple();
    loopBack.edges.push({ id: "back", from: "open_pr", to: "implement" });
    expect(workflowErrors(loopBack)).toEqual([]);
    const stray = simple();
    stray.nodes.push({ id: "review", type: "review" }, { id: "fix", type: "implement" });
    stray.edges.push({ id: "r", from: "review", to: "fix" });
    expect(workflowErrors(stray)).toEqual(["not reachable from entry implement: review, fix"]);
  });

  it("rejects dangling edges", () => {
    const doc = simple();
    doc.edges.push({ id: "dangling", from: "test", to: "ghost" });
    expect(workflowErrors(doc)).toEqual(["edge dangling: to ghost is not a node"]);
    doc.edges.push({ id: "dangling", from: "test", to: "open_pr" });
    expect(workflowErrors(doc)).toContain("duplicate edge id dangling");
  });

  it("checks conditions are well-formed and fit the node they leave", () => {
    const doc = simple();
    doc.edges[0]!.condition = { kind: "tests_passed" };
    expect(workflowErrors(doc)).toEqual(["edge implement-test: condition tests_passed cannot follow a implement node"]);
    doc.edges[0]!.condition = { kind: "bogus" } as never;
    expect(workflowErrors(doc)).toEqual([expect.stringMatching(/condition kind must be one of/)]);
    const ask: WorkflowDocument = {
      entry: "ask", nodes: [{ id: "ask", type: "ask_human" }, { id: "go", type: "implement" }],
      edges: [{ id: "e", from: "ask", to: "go", condition: { kind: "human_answer", matches: "(" } }],
    };
    expect(workflowErrors(ask)).toEqual(["edge e: human_answer.matches is not a valid regular expression"]);
    ask.edges[0]!.condition = { kind: "human_answer", equals: "yes" };
    expect(workflowErrors(ask)).toEqual([]);
    const loop: WorkflowDocument = {
      entry: "a", nodes: [{ id: "a", type: "implement" }, { id: "l", type: "loop" }],
      edges: [{ id: "in", from: "a", to: "l" }, { id: "again", from: "l", to: "a", condition: { kind: "iterations_below", max: 0 } }],
    };
    expect(workflowErrors(loop)).toEqual(["edge again: iterations_below.max must be a positive integer"]);
  });

  it("validates per-node settings", () => {
    const doc: WorkflowDocument = {
      entry: "run", nodes: [{ id: "run", type: "run_command", settings: { agent: "gpt" as never, retries: -1, timeout_minutes: 0, skills: ["a", 1 as never] } }], edges: [],
    };
    expect(workflowErrors(doc)).toEqual([
      "node run: agent must be claude or codex",
      "node run: skills must be an array of strings",
      "node run: timeout_minutes must be a positive integer",
      "node run: retries must be a non-negative integer",
      "node run: run_command needs a command",
    ]);
    expect(workflowErrors({ entry: "p", nodes: [{ id: "p", type: "custom_prompt" }], edges: [] })).toEqual(["node p: custom_prompt needs instructions"]);
    expect(workflowErrors({ entry: "c", nodes: [{ id: "c", type: "condition" }], edges: [] })).toEqual(["node c: a condition node needs outgoing edges"]);
    expect(() => validateWorkflow({})).toThrow(/invalid workflow: nodes must be an array/);
  });
});

describe("WorkflowStore", () => {
  it("creates from templates and documents, unique per project", () => {
    const { s, project } = setup();
    const w = s.createWorkflow(human, project.id, { template: "simple" });
    expect(w).toMatchObject({ project_id: project.id, name: "simple", version: 1, description: WORKFLOW_TEMPLATES[0]!.description });
    expect(w.document).toEqual(WORKFLOW_TEMPLATES[0]!.document);
    expect(() => s.createWorkflow(human, project.id, { template: "simple" })).toThrow(/already exists/);
    expect(() => s.createWorkflow(human, project.id, { template: "nope" })).toThrow(/unknown workflow template/);
    expect(() => s.createWorkflow(human, project.id, { name: "bad", document: { entry: "x", nodes: [], edges: [] } })).toThrow(/invalid workflow/);
    expect(() => s.createWorkflow(human, project.id, { document: simple() })).toThrow(/name is required/);
    const other = s.addProject("other", "/tmp/other");
    expect(s.createWorkflow(human, other.id, { template: "simple" }).name).toBe("simple");
    expect(s.workflows(project.id).map((x) => x.id)).toEqual([w.id]);
  });

  it("versions document changes and keeps old revisions readable", () => {
    const { s, project } = setup();
    const w = s.createWorkflow(human, project.id, { template: "simple" });
    const renamed = s.saveWorkflow(human, w.id, { name: "ship", description: "d" });
    expect(renamed).toMatchObject({ name: "ship", description: "d", version: 1 });
    const doc = simple();
    doc.nodes.push({ id: "review", type: "review", position: { x: 1, y: 2 } });
    doc.edges.push({ id: "pr-review", from: "open_pr", to: "review" });
    const v2 = s.saveWorkflow("agent:bob", w.id, { document: doc });
    expect(v2.version).toBe(2);
    expect(v2.document.nodes).toHaveLength(4);
    expect(s.saveWorkflow(human, w.id, { document: doc }).version).toBe(2);
    expect(s.workflowVersions(w.id)).toMatchObject([{ version: 2, actor: "agent:bob" }, { version: 1, actor: human }]);
    expect(s.getWorkflow(w.id, 1).document.nodes).toHaveLength(3);
    expect(s.getWorkflow(w.id, 1).name).toBe("ship");
    expect(s.getWorkflow(w.id).version).toBe(2);
    expect(() => s.getWorkflow(w.id, 7)).toThrow(/no version 7/);
    expect(() => s.saveWorkflow(human, w.id, { document: { entry: "x", nodes: [], edges: [] } })).toThrow(/invalid workflow/);
    expect(s.getWorkflow(w.id).version).toBe(2);
  });

  it("duplicates with a fresh name and separate history", () => {
    const { s, project } = setup();
    const w = s.createWorkflow(human, project.id, { template: "tdd-loop" });
    const copy = s.duplicateWorkflow(human, w.id);
    expect(copy).toMatchObject({ name: "tdd-loop copy", version: 1, document: w.document });
    expect(s.duplicateWorkflow(human, w.id).name).toBe("tdd-loop copy 2");
    expect(s.duplicateWorkflow(human, w.id, "mine").name).toBe("mine");
    expect(copy.id).not.toBe(w.id);
    expect(s.workflowVersions(copy.id)).toHaveLength(1);
  });

  it("links workflows to projects and tasks, same project only", () => {
    const { s, project } = setup();
    const other = s.addProject("other", "/tmp/other");
    const w = s.createWorkflow(human, project.id, { template: "plan-first" });
    const foreign = s.createWorkflow(human, other.id, { template: "simple" });
    expect(s.setDefaultWorkflow(project.id, w.id).default_workflow_id).toBe(w.id);
    expect(() => s.setDefaultWorkflow(project.id, foreign.id)).toThrow(/another project/);
    const t = s.create(human, { title: "x", project: project.id });
    expect(t.workflow_id).toBeNull();
    expect(s.workflowForTask(t)?.id).toBe(w.id);
    const own = s.createWorkflow(human, project.id, { template: "simple" });
    expect(s.setTaskWorkflow(human, t.id, own.id).workflow_id).toBe(own.id);
    expect(s.workflowForTask(s.get(t.id))?.id).toBe(own.id);
    expect(s.events(t.id).at(-1)).toMatchObject({ kind: "update", body: "workflow: simple" });
    expect(() => s.setTaskWorkflow(human, t.id, foreign.id)).toThrow(/another project/);
    expect(s.setTaskWorkflow(human, t.id, null).workflow_id).toBeNull();
    expect(s.setDefaultWorkflow(project.id, null).default_workflow_id).toBeNull();
    expect(s.workflowForTask(s.get(t.id))).toBeNull();
  });

  it("deleting a workflow detaches tasks and the project default", () => {
    const { s, project } = setup();
    const w = s.createWorkflow(human, project.id, { template: "simple" });
    s.setDefaultWorkflow(project.id, w.id);
    const t = s.create(human, { title: "x", project: project.id });
    s.setTaskWorkflow(human, t.id, w.id);
    s.saveWorkflow(human, w.id, { document: { ...simple(), edges: simple().edges.slice(0, 2) } });
    expect(s.deleteWorkflow(w.id)).toEqual({ deleted: w.id, detached_tasks: 1 });
    expect(s.get(t.id).workflow_id).toBeNull();
    expect(s.getProject(project.id).default_workflow_id).toBeNull();
    expect(() => s.getWorkflow(w.id)).toThrow(/not found/);
    expect(s.workflows(project.id)).toEqual([]);
  });
});
