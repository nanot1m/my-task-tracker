import { expect, test } from "vitest";
import { artifactKind, artifactLocation, artifactTitle, isFileArtifact, previewMode } from "./artifacts";

test("infers the artifact type from a url or path", () => {
  expect(artifactKind("https://github.com/o/r/pull/12")).toBe("pr");
  expect(artifactKind("https://github.com/o/r/pull/12/files")).toBe("pr");
  expect(artifactKind("https://github.com/o/r/commit/0123abcdef")).toBe("commit");
  expect(artifactKind("0123abcdef")).toBe("commit");
  expect(artifactKind("https://github.com/o/r/tree/task/abc")).toBe("branch");
  expect(artifactKind("https://gitlab.com/o/r/-/tree/main")).toBe("branch");
  expect(artifactKind("task/0625f5")).toBe("branch");
  expect(artifactKind("main")).toBe("branch");
  expect(artifactKind("https://example.com/shot.PNG")).toBe("image");
  expect(artifactKind("/tmp/wt/shot.png")).toBe("image");
  expect(artifactKind("./screens/a.webp")).toBe("image");
  expect(artifactKind("https://docs.google.com/document/d/x")).toBe("document");
  expect(artifactKind("https://acme.notion.site/spec")).toBe("document");
  expect(artifactKind("https://example.com/report.pdf")).toBe("document");
  expect(artifactKind("docs/report.md")).toBe("document");
  expect(artifactKind("~/notes.txt")).toBe("document");
  expect(artifactKind("/repo/src/index.ts")).toBe("file");
  expect(artifactKind("src/index.ts")).toBe("file");
  expect(artifactKind("https://example.com/build.zip")).toBe("file");
  expect(artifactKind("https://example.com/")).toBe("link");
  expect(artifactKind("https://github.com/o/r/issues/4")).toBe("link");
});

test("only paths are file artifacts", () => {
  expect(isFileArtifact("/repo/a.md")).toBe(true);
  expect(isFileArtifact("docs/a.md")).toBe(true);
  expect(isFileArtifact("task/abc")).toBe(false);
  expect(isFileArtifact("https://example.com/a.md")).toBe(false);
});

test("shows the host for links and a short path for files", () => {
  const o = { projectPath: "/Users/me/dev/repo", projectName: "repo", taskId: "abc" };
  expect(artifactLocation("https://www.github.com/o/r/pull/1", o)).toBe("github.com");
  expect(artifactLocation("/Users/me/dev/repo/docs/a.md", o)).toBe("docs/a.md");
  expect(artifactLocation("/Users/me/.my-task-tracker/worktrees/repo-abc/out/shot.png", o)).toBe("out/shot.png");
  expect(artifactLocation("/Users/me/.my-task-tracker/worktrees/repo-xyz/out/shot.png", o)).toBe("~/.my-task-tracker/worktrees/repo-xyz/out/shot.png");
  expect(artifactLocation("/home/me/x.md", { taskId: "abc" })).toBe("~/x.md");
  expect(artifactLocation("task/abc", o)).toBe("");
});

test("titles prefer the label, then the PR number, file name or stripped url", () => {
  expect(artifactTitle({ url: "https://github.com/o/r/pull/7", label: null })).toBe("#7");
  expect(artifactTitle({ url: "https://github.com/o/r/pull/7", label: "PR #7" })).toBe("#7");
  expect(artifactTitle({ url: "https://github.com/o/r/pull/7", label: "Fix the thing" })).toBe("#7 · Fix the thing");
  expect(artifactTitle({ url: "/repo/docs/report.md", label: null })).toBe("report.md");
  expect(artifactTitle({ url: "/repo/docs/report.md", label: "Report" })).toBe("Report");
  expect(artifactTitle({ url: "task/abc", label: null })).toBe("task/abc");
  expect(artifactTitle({ url: "https://www.example.com/x", label: null })).toBe("example.com/x");
});

test("picks a preview mode from the extension", () => {
  expect(previewMode("README.md")).toBe("markdown");
  expect(previewMode("a.png")).toBe("image");
  expect(previewMode("a.ts")).toBe("code");
  expect(previewMode("Dockerfile")).toBe("code");
  expect(previewMode("a.pdf")).toBe("download");
  expect(previewMode("a.zip")).toBe("download");
});
