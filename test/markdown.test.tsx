// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Markdown, OpenTaskContext, RepoContext } from "../web/src/markdown/Markdown";
import { renderMarkdown, repoOf } from "../web/src/markdown/render";

const el = (html: string) => { const d = document.createElement("div"); d.innerHTML = html; return d; };

test("renders GFM: headings, emphasis, lists, tables, quotes, strikethrough and task lists", () => {
  const d = el(renderMarkdown("# Title\n\nSome **bold** and _it_ and ~~gone~~ and `x`\n\n- a\n- [x] b\n\n1. one\n\n> quote\n\n| h | k |\n|---|---|\n| 1 | 2 |"));
  expect(d.querySelector("h1")?.textContent).toBe("Title");
  expect(d.querySelector("strong")?.textContent).toBe("bold");
  expect(d.querySelector("em")?.textContent).toBe("it");
  expect(d.querySelector("del")?.textContent).toBe("gone");
  expect(d.querySelector("code")?.textContent).toBe("x");
  expect(d.querySelectorAll("ul li")).toHaveLength(2);
  expect(d.querySelector("ol li")?.textContent).toBe("one");
  expect(d.querySelector("blockquote")?.textContent?.trim()).toBe("quote");
  expect(d.querySelector("table td")?.textContent).toBe("1");
  expect(d.querySelector("input[type=checkbox]")).toHaveProperty("checked", true);
});

test("fenced code is highlighted and gets a copy button", () => {
  const d = el(renderMarkdown("```ts\nconst a = 1;\n```"));
  expect(d.querySelector(".codeblock button.copy")?.textContent).toBe("Copy");
  expect(d.querySelector("pre code.language-ts .hljs-keyword")?.textContent).toBe("const");
  expect(d.querySelector("pre")?.textContent).toBe("const a = 1;");
  expect(el(renderMarkdown("```nope\n<b>\n```")).querySelector("pre code")?.textContent).toBe("<b>");
});

test("links open in a new tab, bare URLs autolink and unsafe URLs or raw HTML are dropped", () => {
  const a = el(renderMarkdown("[x](https://example.com) and https://example.org/p?q=1")).querySelectorAll("a");
  expect(a).toHaveLength(2);
  for (const l of a) { expect(l.getAttribute("target")).toBe("_blank"); expect(l.getAttribute("rel")).toContain("noopener"); }
  expect(a[1]!.getAttribute("href")).toBe("https://example.org/p?q=1");
  const bad = el(renderMarkdown("[j](javascript:alert(1)) <script>alert(1)</script> <img src=x onerror=alert(1)> [d](data:text/html,hi)"));
  expect(bad.querySelector("script")).toBeNull();
  expect(bad.querySelector("img")).toBeNull();
  for (const l of bad.querySelectorAll("a")) expect(l.hasAttribute("href")).toBe(false);
  expect(bad.textContent).toContain("<script>");
});

test("images render lazily with alt text", () => {
  const img = el(renderMarkdown("![shot](https://example.com/a.png)")).querySelector("img")!;
  expect(img.getAttribute("src")).toBe("https://example.com/a.png");
  expect(img.getAttribute("alt")).toBe("shot");
  expect(img.getAttribute("loading")).toBe("lazy");
});

test("task ids and PR refs become links; words and unknown repos stay text", () => {
  const d = el(renderMarkdown("see 02b624 and #141 but not decade or a02b624x", "https://github.com/o/r"));
  const links = [...d.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);
  expect(links).toEqual([["02b624", "/tasks/02b624"], ["#141", "https://github.com/o/r/pull/141"]]);
  expect(el(renderMarkdown("#141")).querySelector("a")).toBeNull();
  expect(el(renderMarkdown("`02b624`")).querySelector("a")).toBeNull();
  expect(repoOf([{ artifacts: [{ url: "x" }] }, { artifacts: [{ url: "https://github.com/o/r/pull/7" }] }])).toBe("https://github.com/o/r");
  expect(repoOf([])).toBeNull();
});

test("line breaks inside a paragraph are kept", () => {
  expect(el(renderMarkdown("one\ntwo")).querySelectorAll("br")).toHaveLength(1);
});

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

test("clicking a task link opens the task in-app and the copy button copies the code", async () => {
  const opened: string[] = [];
  const written: string[] = [];
  Object.defineProperty(navigator, "clipboard", { value: { writeText: (t: string) => { written.push(t); return Promise.resolve(); } }, configurable: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <RepoContext.Provider value="https://github.com/o/r"><OpenTaskContext.Provider value={(id) => opened.push(id)}>
      <Markdown text={"fix 02b624 in #3\n\n```\nhi\n```"} />
    </OpenTaskContext.Provider></RepoContext.Provider>,
  ));
  const [task, pr] = [...host.querySelectorAll("a")];
  const ev = () => new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  const e1 = ev(); task!.dispatchEvent(e1);
  expect(opened).toEqual(["02b624"]);
  expect(e1.defaultPrevented).toBe(true);
  const e2 = ev(); pr!.dispatchEvent(e2);
  expect(e2.defaultPrevented).toBe(false);
  await act(async () => { host.querySelector("button.copy")!.dispatchEvent(ev()); });
  expect(written).toEqual(["hi"]);
  act(() => root.unmount());
});
