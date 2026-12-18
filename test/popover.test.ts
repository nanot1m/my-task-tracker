import { describe, expect, it } from "vitest";
import { place } from "../web/src/popover";

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
const viewport = { width: 800, height: 600 };

describe("place", () => {
  it("opens below by default", () => {
    expect(place(rect(100, 100, 40, 20), { width: 150, height: 100 }, "start", { viewport })).toEqual({ top: 124, left: 100, placement: "bottom" });
  });
  it("flips above when there is no room below", () => {
    expect(place(rect(100, 550, 40, 20), { width: 150, height: 100 }, "start", { viewport })).toEqual({ top: 446, left: 100, placement: "top" });
  });
  it("stays below when neither side fits", () => {
    expect(place(rect(100, 300, 40, 20), { width: 150, height: 500 }, "start", { viewport }).placement).toBe("bottom");
  });
  it("prefers above when asked and falls back below", () => {
    expect(place(rect(100, 100, 40, 20), { width: 150, height: 50 }, "center", { viewport, side: "top" })).toEqual({ top: 46, left: 45, placement: "top" });
    expect(place(rect(100, 20, 40, 20), { width: 150, height: 50 }, "center", { viewport, side: "top" }).placement).toBe("bottom");
  });
  it("shifts horizontally to stay inside the viewport", () => {
    expect(place(rect(780, 100, 20, 20), { width: 150, height: 50 }, "end", { viewport }).left).toBe(642);
    expect(place(rect(0, 100, 20, 20), { width: 150, height: 50 }, "center", { viewport }).left).toBe(8);
  });
  it("prefers above when asked and falls back below at the top edge", () => {
    expect(place(rect(100, 300, 200, 80), { width: 150, height: 40 }, "center", { viewport, side: "top" })).toEqual({ top: 256, left: 125, placement: "top" });
    expect(place(rect(100, 20, 200, 80), { width: 150, height: 40 }, "center", { viewport, side: "top" })).toEqual({ top: 104, left: 125, placement: "bottom" });
  });
  it("keeps the panel inside extra bounds on both axes", () => {
    const bounds = { left: 200, top: 100, right: 700, bottom: 500, width: 500, height: 400 };
    // Anchor hugging the bounds' left edge: centred placement would spill past it.
    expect(place(rect(200, 300, 40, 20), { width: 150, height: 40 }, "center", { viewport, side: "top", bounds }).left).toBe(208);
    // Anchor at the bounds' right edge.
    expect(place(rect(660, 300, 40, 20), { width: 150, height: 40 }, "center", { viewport, side: "top", bounds }).left).toBe(542);
    // No room above inside the bounds, even though the viewport has room: go below.
    expect(place(rect(400, 110, 40, 20), { width: 150, height: 40 }, "center", { viewport, side: "top", bounds })).toEqual({ top: 134, left: 345, placement: "bottom" });
    // Neither side fits inside the bounds: clamp to the bounds' top edge.
    expect(place(rect(400, 110, 40, 370), { width: 150, height: 40 }, "center", { viewport, side: "top", bounds }).top).toBe(108);
    // The bounds never let the panel escape the viewport either.
    const wide = { left: -100, top: -100, right: 1000, bottom: 1000, width: 1100, height: 1100 };
    expect(place(rect(790, 10, 20, 20), { width: 150, height: 40 }, "center", { viewport, side: "top", bounds: wide })).toEqual({ top: 34, left: 642, placement: "bottom" });
  });
});
