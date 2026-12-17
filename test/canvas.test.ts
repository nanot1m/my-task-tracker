import { describe, expect, it } from "vitest";
import { summarizeCanvas } from "../src/canvas.js";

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
