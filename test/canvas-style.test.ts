import { describe, expect, it } from "vitest";
import { applyCanvasOps, summarizeCanvas } from "../src/canvas.js";
import { describeStyle, resolveShapeStyle, resolveTextStyle, shapeProps, textProps } from "../src/canvas-style.js";

const els = (doc: { elements?: unknown }) => doc.elements as Record<string, unknown>[];

describe("preset resolution", () => {
  it("layers batch default, role preset and explicit fields", () => {
    expect(resolveShapeStyle({ strokeWidth: 4 }, { role: "danger", backgroundColor: "#fff" }))
      .toEqual({ role: "danger", strokeColor: "#e03131", backgroundColor: "#fff", fillStyle: "solid", strokeWidth: 4 });
    expect(resolveTextStyle({ role: "title" }, { fontFamily: "code" })).toEqual({ role: "title", fontSize: 36, fontFamily: "code" });
  });

  it("ignores roles and fields of the other kind", () => {
    expect(resolveShapeStyle({ role: "title", fontSize: 40, strokeColor: "#000" })).toEqual({ strokeColor: "#000" });
    expect(resolveTextStyle({ role: "primary", backgroundColor: "#fff", opacity: 50 })).toEqual({});
  });
});

describe("property mapping", () => {
  it("maps shape fields to Excalidraw properties", () => {
    expect(shapeProps("rectangle", { roundness: "sharp", fillStyle: "hachure", opacity: 40, startArrowhead: "dot" }))
      .toEqual({ roundness: null, fillStyle: "hachure", opacity: 40 });
    expect(shapeProps("ellipse", { roundness: "round" })).toEqual({ roundness: { type: 2 } });
    expect(shapeProps("arrow", { startArrowhead: "none", endArrowhead: "triangle" })).toEqual({ startArrowhead: null, endArrowhead: "triangle" });
    expect(shapeProps("rectangle", resolveShapeStyle({ role: "container" })))
      .toMatchObject({ strokeStyle: "dashed", strokeWidth: 1, roughness: 0, roundness: { type: 3 }, customData: { role: "container" } });
  });

  it("maps text fields, including font family ids", () => {
    expect(textProps({ fontFamily: "normal", fontSize: 14, textAlign: "right" })).toEqual({ fontFamily: 6, fontSize: 14, textAlign: "right" });
    expect(textProps({ fontFamily: "code" })).toEqual({ fontFamily: 3 });
    expect(textProps(resolveTextStyle({ role: "caption" }))).toEqual({ fontSize: 14, fontFamily: 6, strokeColor: "#868e96", customData: { role: "caption" } });
  });
});

describe("styled ops", () => {
  it("styles shapes, labels, arrows and standalone text", () => {
    const { document, created } = applyCanvasOps({}, [
      { op: "add_text", text: "Plan", style: { role: "title" } },
      { op: "add_shape", shape: "rectangle", label: "API", style: { role: "success", fontFamily: "code" } },
      { op: "add_shape", shape: "ellipse", label: "DB", style: { strokeColor: "#1971c2", strokeStyle: "dotted" } },
      { op: "add_arrow", from: "API", to: "DB", style: { endArrowhead: "bar", startArrowhead: "dot" } },
    ]);
    const [title, api, apiLabel, db, , arrow] = created.map((id) => els(document).find((e) => e.id === id)!);
    expect(title).toMatchObject({ fontSize: 36, fontFamily: 6, customData: { role: "title" } });
    expect(title.width).toBeGreaterThan(80);
    expect(api).toMatchObject({ strokeColor: "#2f9e44", backgroundColor: "#b2f2bb", customData: { role: "success" } });
    expect(apiLabel).toMatchObject({ fontFamily: 3, strokeColor: "#1e1e1e", fontSize: 20 });
    expect(db).toMatchObject({ strokeColor: "#1971c2", strokeStyle: "dotted" });
    expect(arrow).toMatchObject({ startArrowhead: "dot", endArrowhead: "bar" });
    const s = summarizeCanvas(document);
    expect(s.texts[0]!.style).toBe("title, 36px, normal");
    expect(s.shapes.map((x) => x.style)).toEqual(["success, stroke #2f9e44, fill #b2f2bb", "stroke #1971c2, dotted"]);
    expect(s.arrows[0]!.style).toBe("dot→bar");
  });

  it("applies the batch default under per-op style", () => {
    const { document, created } = applyCanvasOps({}, [
      { op: "add_shape", shape: "rectangle", label: "A" },
      { op: "add_shape", shape: "rectangle", label: "B", style: { role: "danger" } },
      { op: "add_text", text: "c" },
    ], { role: "primary", strokeWidth: 1, fontFamily: "normal" });
    const [a, aLabel, b, , c] = created.map((id) => els(document).find((e) => e.id === id)!);
    expect(a).toMatchObject({ strokeColor: "#1971c2", strokeWidth: 1 });
    expect(aLabel).toMatchObject({ fontFamily: 6 });
    expect(b).toMatchObject({ strokeColor: "#e03131", strokeWidth: 1 });
    expect(c).toMatchObject({ fontFamily: 6, strokeColor: "#1e1e1e" });
  });

  it("restyles existing elements with update", () => {
    const a = applyCanvasOps({}, [{ op: "add_shape", shape: "rectangle", label: "A", x: 0, y: 0 }, { op: "add_text", text: "t" }]);
    const b = applyCanvasOps(a.document, [
      { op: "update", id: "A", style: { role: "warning", fontSize: 30 } },
      { op: "update", id: a.created[2]!, style: { role: "caption" } },
    ]);
    const shape = els(b.document).find((e) => e.id === a.created[0])!;
    const label = els(b.document).find((e) => e.id === a.created[1])!;
    expect(shape).toMatchObject({ backgroundColor: "#ffec99", version: 2 });
    expect(label).toMatchObject({ fontSize: 30, version: 2 });
    expect((label.x as number) < 100).toBe(true);
    expect(summarizeCanvas(b.document).texts[0]!.style).toBe("caption, 14px, normal, #868e96");
  });

  it("describes unstyled elements as undefined", () => {
    expect(describeStyle({ type: "rectangle", strokeColor: "#1e1e1e", backgroundColor: "transparent", strokeWidth: 2 })).toBeUndefined();
    expect(describeStyle({ type: "arrow", endArrowhead: "arrow" })).toBeUndefined();
    expect(describeStyle({ type: "text", fontSize: 20, fontFamily: 5 })).toBeUndefined();
  });
});
