import { describe, expect, it } from "vitest";
import { applyCanvasOps, summarizeCanvas } from "../src/canvas.js";

const doc = {
  type: "excalidraw",
  elements: [
    { id: "a", type: "rectangle", boundElements: [{ id: "at", type: "text" }], groupIds: ["g1"] },
    { id: "at", type: "text", text: "  API\nserver ", containerId: "a", groupIds: ["g1"] },
    { id: "b", type: "ellipse", frameId: "f" },
    { id: "bt", type: "text", text: "DB", containerId: "b" },
    { id: "arr", type: "arrow", startBinding: { elementId: "a" }, endBinding: { elementId: "b" } },
    { id: "note", type: "text", text: "todo: cache" },
    { id: "f", type: "frame", name: "Storage" },
    { id: "gone", type: "rectangle", isDeleted: true },
    { id: "img", type: "image" },
  ],
};

describe("summarizeCanvas", () => {
  it("summarizes labels, arrows, frames, groups", () => {
    const s = summarizeCanvas(doc);
    expect(s.texts).toEqual([{ id: "note", text: "todo: cache" }]);
    expect(s.shapes).toEqual([
      { id: "a", type: "rectangle", label: "API server", frame: undefined },
      { id: "b", type: "ellipse", label: "DB", frame: "Storage" },
    ]);
    expect(s.arrows).toEqual([{ id: "arr", from: "API server", to: "DB", label: undefined }]);
    expect(s.frames).toEqual([{ id: "f", name: "Storage", children: ["b"] }]);
    expect(s.groups).toEqual([{ id: "g1", members: ["a", "at"] }]);
    expect(s.images).toBe(1);
  });

  it("handles empty or malformed documents", () => {
    expect(summarizeCanvas({})).toMatchObject({ texts: [], shapes: [], arrows: [] });
    expect(summarizeCanvas({ elements: "nope" })).toMatchObject({ shapes: [] });
  });
});

describe("applyCanvasOps", () => {
  it("builds shapes with bound labels and standalone text", () => {
    const { document, created } = applyCanvasOps({}, [
      { op: "add_shape", shape: "rectangle", label: "API", x: 10, y: 20, width: 200, height: 100 },
      { op: "add_text", text: "note" },
    ]);
    const els = document.elements as Record<string, unknown>[];
    expect(created).toHaveLength(3);
    const [shape, label, note] = els as [Record<string, unknown>, Record<string, unknown>, Record<string, unknown>];
    expect(shape).toMatchObject({ id: created[0], type: "rectangle", x: 10, y: 20, width: 200, height: 100, version: 1, isDeleted: false, boundElements: [{ id: created[1], type: "text" }] });
    expect(typeof shape.seed).toBe("number");
    expect(label).toMatchObject({ type: "text", text: "API", containerId: shape.id, textAlign: "center", verticalAlign: "middle" });
    expect((label.x as number) > 10 && (label.x as number) < 210).toBe(true);
    expect(note).toMatchObject({ type: "text", text: "note", containerId: null });
    expect(document).toMatchObject({ type: "excalidraw", version: 2 });
    expect(summarizeCanvas(document).shapes).toEqual([{ id: shape.id, type: "rectangle", label: "API", frame: undefined }]);
  });

  it("binds arrows to both ends, resolving labels", () => {
    const first = applyCanvasOps({}, [
      { op: "add_shape", shape: "rectangle", label: "API", x: 0, y: 0, width: 100, height: 100 },
      { op: "add_shape", shape: "ellipse", label: "DB", x: 400, y: 0, width: 100, height: 100 },
    ]);
    const { document, created } = applyCanvasOps(first.document, [{ op: "add_arrow", from: "API", to: first.created[2]!, label: "reads" }]);
    const els = document.elements as Record<string, unknown>[];
    const arrow = els.find((e) => e.id === created[0])!;
    expect(arrow).toMatchObject({ type: "arrow", startBinding: { elementId: first.created[0], focus: 0, gap: 8 }, endBinding: { elementId: first.created[2], focus: 0, gap: 8 }, endArrowhead: "arrow" });
    expect((arrow.x as number) >= 100).toBe(true);
    const points = arrow.points as number[][];
    expect(points[0]).toEqual([0, 0]);
    expect((arrow.x as number) + points[1]![0]!).toBeLessThanOrEqual(400);
    expect(arrow.boundElements).toEqual([{ id: created[1], type: "text" }]);
    for (const id of [first.created[0], first.created[2]]) {
      const host = els.find((e) => e.id === id)!;
      expect(host.boundElements).toContainEqual({ id: arrow.id, type: "arrow" });
      expect(host.version).toBe(2);
    }
    expect(summarizeCanvas(document).arrows).toEqual([{ id: arrow.id, from: "API", to: "DB", label: "reads" }]);
    expect(() => applyCanvasOps(document, [{ op: "add_arrow", from: "API", to: "nope" }])).toThrow(/not found/);
  });

  it("updates, deletes with bindings, and clears", () => {
    const a = applyCanvasOps({}, [
      { op: "add_shape", shape: "diamond", label: "A", x: 0, y: 0 },
      { op: "add_shape", shape: "rectangle", x: 300, y: 0 },
    ]);
    const [shapeA, labelA, shapeB] = a.created as [string, string, string];
    const b = applyCanvasOps(a.document, [
      { op: "add_arrow", from: shapeA, to: shapeB },
      { op: "update", id: shapeA, label: "A2", x: 50 },
      { op: "update", id: shapeB, label: "B" },
    ]);
    let els = b.document.elements as Record<string, unknown>[];
    expect(els.find((e) => e.id === labelA)).toMatchObject({ text: "A2", x: expect.any(Number) });
    expect(els.find((e) => e.id === shapeA)).toMatchObject({ x: 50 });
    expect(summarizeCanvas(b.document).shapes.map((s) => s.label)).toEqual(["A2", "B"]);
    const c = applyCanvasOps(b.document, [{ op: "delete", id: shapeB }]);
    els = c.document.elements as Record<string, unknown>[];
    expect(els.find((e) => e.id === shapeB)).toMatchObject({ isDeleted: true });
    expect(els.find((e) => e.id === b.created[0])).toMatchObject({ endBinding: null });
    expect(summarizeCanvas(c.document).shapes).toHaveLength(1);
    const d = applyCanvasOps(c.document, [{ op: "clear" }]);
    expect(summarizeCanvas(d.document)).toMatchObject({ shapes: [], arrows: [], texts: [] });
  });
});
