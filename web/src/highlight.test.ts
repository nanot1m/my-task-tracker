import { expect, test } from "vitest";
import { tokenize } from "./highlight";

test("splits code into comments, strings, numbers and keywords", () => {
  expect(tokenize('const x = "a // not comment"; // yes\nreturn 42')).toEqual([
    { type: "keyword", text: "const" }, { type: "plain", text: " x = " }, { type: "string", text: '"a // not comment"' }, { type: "plain", text: "; " },
    { type: "comment", text: "// yes" }, { type: "plain", text: "\n" }, { type: "keyword", text: "return" }, { type: "plain", text: " " }, { type: "number", text: "42" },
  ]);
  expect(tokenize("/* a\nb */ x1 0xff").map((t) => t.type)).toEqual(["comment", "plain", "number"]);
  expect(tokenize("# python\nif a:").map((t) => t.type)).toEqual(["comment", "plain", "keyword", "plain"]);
  expect(tokenize("'unterminated\nnext")).toEqual([{ type: "string", text: "'unterminated" }, { type: "plain", text: "\nnext" }]);
});
