// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Task } from "../types";
import { ArtifactList } from "./ArtifactList";

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); HTMLDialogElement.prototype.showModal = vi.fn(); });
afterEach(() => vi.unstubAllGlobals());

const now = new Date().toISOString();
const task = {
  id: "abc", title: "x", status: "in_review", assignee: "agent:1", created_by: "human:a", updated_at: now, auto_merge_effective: false,
  artifacts: [
    { url: "https://github.com/o/r/pull/7", label: null, actor: "agent:1", created_at: now, pr: null },
    { url: "/Users/me/dev/repo/docs/report.md", label: "Report", actor: "agent:1", created_at: now, pr: null },
    { url: "/Users/me/dev/repo/shot.png", label: null, actor: "human:a", created_at: now, pr: null },
    { url: "https://example.com/spec", label: null, actor: "human:a", created_at: now, pr: null },
  ],
} as unknown as Task;
const project = { id: "p", name: "repo", path: "/Users/me/dev/repo" } as never;

test("lists one row per artifact with its type, location and a count badge", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<ArtifactList t={task} project={project} branch="task/abc" branchUrl={null} showBranch />));
  expect(host.querySelector("h3 .n")?.textContent).toBe("4");
  const rows = [...host.querySelectorAll("li.artifact")];
  expect(rows.map((r) => r.className)).toEqual(["artifact branch", "artifact pr", "artifact document", "artifact image", "artifact link"]);
  expect(rows.map((r) => r.querySelector(".name")?.textContent?.trim())).toEqual(["task/abc", "#7", "Report", "shot.png", "example.com/spec"]);
  expect(rows.map((r) => r.querySelector(".where")?.textContent ?? null)).toEqual([null, "github.com", "docs/report.md", "shot.png", "example.com"]);
  expect(rows[1]?.querySelector(".pr-status")).not.toBeNull();
  expect(rows[4]?.querySelector("a")?.getAttribute("target")).toBe("_blank");
  await act(async () => (rows[2]?.querySelector("button.name") as HTMLButtonElement).click());
  expect(host.querySelector("dialog.file-preview")?.getAttribute("aria-label")).toBe("Preview of report.md");
  act(() => root.unmount());
});
