import { describe, expect, it } from "vitest";
import { Store } from "../src/store.js";
import { WORKFLOW_TEMPLATES, workflowErrors, type WorkflowDocument } from "../src/workflow.js";
import { addNode, connect, conditionLabel, conditionsFor, errorsById, history, moveNode, nextId, push, redo, removeEdges, removeNodes, setEntry, toDocument, toGraph, undo, updateEdge, updateNode, updateSettings } from "../web/src/workflows/graph.js";

const simple = (): WorkflowDocument => structuredClone(WORKFLOW_TEMPLATES[0]!.document);

describe("graph editing helpers", () => {
  it("adds nodes with unique ids and makes the first one the entry", () => {
    let doc: WorkflowDocument = { entry: "", nodes: [], edges: [] };
    doc = addNode(doc, "implement", { x: 10.4, y: 20.6 });
    expect(doc).toEqual({ entry: "implement", nodes: [{ id: "implement", type: "implement", position: { x: 10, y: 21 } }], edges: [] });
    doc = addNode(doc, "implement", { x: 0, y: 0 });
    expect(doc.nodes.map((n) => n.id)).toEqual(["implement", "implement_2"]);
    expect(nextId("a", ["a", "a_2", "a_3"])).toBe("a_4");
    expect(addNode(doc, "ask_human", { x: 0, y: 0 }).nodes.at(-1)?.settings).toEqual({ question: "", options: ["yes", "no"] });
  });

  it("connects nodes once and drops edges with removed nodes", () => {
    let doc = simple();
    doc = connect(doc, "open_pr", "implement");
    expect(doc.edges.at(-1)).toEqual({ id: "open_pr-implement", from: "open_pr", to: "implement" });
    expect(connect(doc, "open_pr", "implement")).toBe(doc);
    doc = removeNodes(doc, ["test"]);
    expect(doc.nodes.map((n) => n.id)).toEqual(["implement", "open_pr"]);
    expect(doc.edges.map((e) => e.id)).toEqual(["open_pr-implement"]);
    expect(removeNodes(doc, ["implement"]).entry).toBe("open_pr");
    expect(removeEdges(doc, ["open_pr-implement"]).edges).toEqual([]);
  });

  it("updates settings, labels, edges and the entry without leaving empty values", () => {
    let doc = simple();
    doc = updateSettings(doc, "implement", { agent: "codex", instructions: "Be brief" });
    doc = updateSettings(doc, "implement", { instructions: "", retries: 2 });
    expect(doc.nodes[0]!.settings).toEqual({ agent: "codex", retries: 2 });
    doc = updateNode(doc, "implement", { label: "Build" });
    expect(doc.nodes[0]!.label).toBe("Build");
    doc = updateNode(doc, "implement", { label: undefined });
    expect("label" in doc.nodes[0]!).toBe(false);
    doc = updateEdge(doc, "test-open_pr", { condition: { kind: "tests_failed" }, label: undefined });
    expect(doc.edges[1]).toEqual({ id: "test-open_pr", from: "test", to: "open_pr", condition: { kind: "tests_failed" } });
    doc = moveNode(doc, "test", { x: 100.2, y: 50 });
    expect(doc.nodes[1]!.position).toEqual({ x: 100, y: 50 });
    expect(setEntry(doc, "test").entry).toBe("test");
    expect(workflowErrors(setEntry(doc, "test"))).toEqual([]);
  });

  it("offers only the conditions the server accepts for a source node and labels them", () => {
    expect(conditionsFor("test")).toEqual(["always", "tests_passed", "tests_failed"]);
    expect(conditionsFor("implement")).toEqual(["always"]);
    expect(conditionsFor(undefined)).toEqual(["always"]);
    expect(conditionLabel(undefined)).toBe("");
    expect(conditionLabel({ kind: "tests_passed" })).toBe("tests passed");
    expect(conditionLabel({ kind: "human_answer", equals: "approve" })).toBe("= approve");
    expect(conditionLabel({ kind: "iterations_below", max: 5 })).toBe("< 5 iterations");
  });

  it("routes validation messages to the node or edge they name", () => {
    const doc = simple();
    doc.nodes.push({ id: "stray", type: "run_command" });
    doc.edges.push({ id: "bad", from: "implement", to: "open_pr", condition: { kind: "tests_passed" } });
    const grouped = errorsById(workflowErrors(doc));
    expect(grouped.nodes.get("stray")).toEqual(["run_command needs a command", "not reachable from the entry node"]);
    expect(grouped.edges.get("bad")).toEqual(["condition tests_passed cannot follow a implement node"]);
    expect(grouped.general).toEqual([]);
    expect(errorsById(["workflow needs at least one node"]).general).toEqual(["workflow needs at least one node"]);
    const graph = toGraph(doc);
    expect(graph.nodes.find((n) => n.id === "stray")?.data.errors).toHaveLength(2);
    expect(graph.edges.find((e) => e.id === "bad")?.data?.errors).toHaveLength(1);
  });

  it("converts to React Flow and back without changing the document", () => {
    for (const t of WORKFLOW_TEMPLATES) {
      const { nodes, edges } = toGraph(t.document);
      expect(nodes.map((n) => n.data.entry)).toEqual(t.document.nodes.map((n) => n.id === t.document.entry));
      expect(toDocument(nodes, edges, t.document.entry)).toEqual(t.document);
    }
    const unplaced = toGraph({ entry: "a", nodes: [{ id: "a", type: "plan" }, { id: "b", type: "test" }], edges: [] });
    expect(unplaced.nodes.map((n) => n.position)).toEqual([{ x: 0, y: 0 }, { x: 260, y: 0 }]);
    expect(unplaced.edges).toEqual([]);
    expect(toGraph(simple()).edges.map((e) => e.label)).toEqual(["", "passed", "failed"]);
  });
});

describe("undo history", () => {
  it("undoes and redoes, dropping the redo stack on a new change", () => {
    const a = simple();
    let h = history(a);
    const b = removeEdges(a, ["test-implement"]);
    h = push(h, b);
    expect(push(h, b)).toBe(h);
    h = undo(h);
    expect(h.present).toBe(a);
    expect(h.future).toEqual([b]);
    h = redo(h);
    expect(h.present).toBe(b);
    expect(undo(history(a))).toEqual(history(a));
    h = undo(h);
    h = push(h, removeNodes(a, ["open_pr"]));
    expect(h.future).toEqual([]);
  });

  it("collapses a drag of one node into a single step", () => {
    let h = history(simple());
    h = push(h, moveNode(h.present, "test", { x: 1, y: 1 }), "test");
    h = push(h, moveNode(h.present, "test", { x: 2, y: 2 }), "test");
    h = push(h, moveNode(h.present, "test", { x: 3, y: 3 }), "test");
    expect(h.past).toHaveLength(1);
    h = push(h, moveNode(h.present, "implement", { x: 9, y: 9 }), "implement");
    expect(h.past).toHaveLength(2);
    h = push(h, moveNode(h.present, "implement", { x: 10, y: 10 }));
    expect(h.past).toHaveLength(3);
    expect(undo(undo(undo(h))).present).toEqual(simple());
  });
});

describe("save round trip", () => {
  it("edits a graph, saves through the store and reloads the same document", () => {
    const s = new Store(":memory:");
    const project = s.addProject("app", "/tmp/app");
    const w = s.createWorkflow("human:alice", project.id, { template: "simple" });
    let doc = w.document;
    doc = addNode(doc, "review", { x: 520, y: 140 });
    doc = removeEdges(doc, ["test-open_pr"]);
    doc = connect(doc, "test", "review");
    doc = updateEdge(doc, "test-review", { condition: { kind: "tests_passed" }, label: "green" });
    doc = connect(doc, "review", "open_pr");
    doc = updateSettings(doc, "review", { agent: "claude", model: "claude-opus-5-5", skills: ["tdd"], retries: 1, timeout_minutes: 30, instructions: "Focus on correctness." });
    doc = updateNode(doc, "review", { label: "Careful review" });
    const { nodes, edges } = toGraph(doc);
    const sent = toDocument(nodes, edges, doc.entry);
    expect(workflowErrors(sent)).toEqual([]);
    const saved = s.saveWorkflow("human:alice", w.id, { document: sent });
    expect(saved.version).toBe(2);
    expect(saved.document).toEqual(sent);
    expect(s.getWorkflow(w.id).document).toEqual(doc);
    expect(toDocument(toGraph(saved.document).nodes, toGraph(saved.document).edges, saved.document.entry)).toEqual(sent);
    expect(s.getWorkflow(w.id, 1).document).toEqual(w.document);
    expect(s.workflowVersions(w.id).map((v) => v.version)).toEqual([2, 1]);
    expect(() => s.saveWorkflow("human:alice", w.id, { document: removeEdges(sent, ["review-open_pr"]) })).toThrow(/not reachable/);
  });
});
