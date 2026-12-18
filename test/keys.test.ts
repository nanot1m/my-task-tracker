import { expect, test } from "vitest";
import { filterCommands, shortcutFor, stepFocus } from "../web/src/keys";

const key = (key: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
  ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

test("plain letter shortcuts fire only outside text fields; ⌘K works anywhere", () => {
  expect(shortcutFor(key("c"), false)).toBe("create");
  expect(shortcutFor(key("/"), false)).toBe("search");
  expect(shortcutFor(key("j"), false)).toBe("next");
  expect(shortcutFor(key("k"), false)).toBe("prev");
  expect(shortcutFor(key("c"), true)).toBeNull();
  expect(shortcutFor(key("j"), true)).toBeNull();
  expect(shortcutFor(key("j", { metaKey: true }), false)).toBeNull();
  expect(shortcutFor(key("c", { altKey: true }), false)).toBeNull();
  expect(shortcutFor(key("k", { metaKey: true }), true)).toBe("palette");
  expect(shortcutFor(key("K", { ctrlKey: true }), false)).toBe("palette");
  expect(shortcutFor(key("k", { metaKey: true, shiftKey: true }), false)).toBeNull();
});

test("stepFocus clamps at the ends and enters the list from the nearest edge", () => {
  const ids = ["a", "b", "c"];
  expect(stepFocus(ids, null, 1)).toBe("a");
  expect(stepFocus(ids, null, -1)).toBe("c");
  expect(stepFocus(ids, "a", 1)).toBe("b");
  expect(stepFocus(ids, "c", 1)).toBe("c");
  expect(stepFocus(ids, "a", -1)).toBe("a");
  expect(stepFocus(ids, "zzz", 1)).toBe("a");
  expect(stepFocus([], "a", 1)).toBeNull();
});

test("filterCommands matches every word against group and label", () => {
  const cmds = [{ label: "New task" }, { label: "Git", group: "Go to" }, { label: "Fix login · #a1", group: "Open task" }];
  expect(filterCommands(cmds, "")).toEqual(cmds);
  expect(filterCommands(cmds, "go git")).toEqual([cmds[1]]);
  expect(filterCommands(cmds, "task")).toEqual([cmds[0], cmds[2]]);
  expect(filterCommands(cmds, "login fix")).toEqual([cmds[2]]);
  expect(filterCommands(cmds, "nope")).toEqual([]);
});
