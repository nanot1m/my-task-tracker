import { describe, expect, it } from "vitest";
import { place } from "../web/src/popover";

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
const viewport = { width: 800, height: 600 };

describe("place", () => {
  it("opens below by default", () => {
    expect(place(rect(100, 100, 40, 20), { width: 150, height: 100 }, "start", viewport)).toEqual({ top: 124, left: 100, placement: "bottom" });
  });
  it("flips above when there is no room below", () => {
    expect(place(rect(100, 550, 40, 20), { width: 150, height: 100 }, "start", viewport)).toEqual({ top: 446, left: 100, placement: "top" });
  });
  it("stays below when neither side fits", () => {
    expect(place(rect(100, 300, 40, 20), { width: 150, height: 500 }, "start", viewport).placement).toBe("bottom");
  });
  it("prefers above when asked and falls back below", () => {
    expect(place(rect(100, 100, 40, 20), { width: 150, height: 50 }, "center", viewport, "top")).toEqual({ top: 46, left: 45, placement: "top" });
    expect(place(rect(100, 20, 40, 20), { width: 150, height: 50 }, "center", viewport, "top").placement).toBe("bottom");
  });
  it("shifts horizontally to stay inside the viewport", () => {
    expect(place(rect(780, 100, 20, 20), { width: 150, height: 50 }, "end", viewport).left).toBe(642);
    expect(place(rect(0, 100, 20, 20), { width: 150, height: 50 }, "center", viewport).left).toBe(8);
  });
});
