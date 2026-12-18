import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const css = ["global", "board"].map((f) => readFileSync(new URL(`../web/src/${f}.css`, import.meta.url), "utf8")).join("\n");
const rule = (selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...css.matchAll(new RegExp(`^${escaped} \\{([^}]*)\\}`, "gm"))].map((m) => m[1]).join(" ");
};

test("board columns start at the left edge with a 424px cap and 16px gaps", () => {
  expect(rule(".column")).toContain("max-width: var(--col-max)");
  expect(rule(":root")).toContain("--col-max: 424px");
  expect(rule(".board")).toContain("gap: var(--sp-4)");
  expect(rule(".board")).toContain("overflow-x: auto");
  expect(css).not.toMatch(/\.column:first-child \{[^}]*margin-left: auto/);
  expect(css).not.toMatch(/\.column:last-child \{[^}]*margin-right: auto/);
  expect(rule(".board")).not.toMatch(/justify-content: (center|safe center)/);
});

test("toolbar shares the board's horizontal padding so it lines up with the first column", () => {
  expect(rule(".toolbar")).toContain("padding: 0 var(--sp-4)");
  expect(rule(".toolbar-row")).toContain("height: var(--toolbar-h)");
  expect(rule(":root")).toContain("--toolbar-h: 40px");
  expect(rule(".board-search")).toContain("flex: 0 1 320px");
  expect(rule(".board")).toContain("padding: var(--sp-4)");
  expect(css).not.toMatch(/\.board-page \.toolbar \{[^}]*padding-inline/);
});
