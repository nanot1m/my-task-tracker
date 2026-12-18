import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { artifactContentType, artifactRoots, resolveArtifactPath } from "../src/artifacts.js";
import { Store } from "../src/store.js";

const tree = () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "tt-art-")));
  const project = join(base, "repo");
  const worktree = join(base, "worktrees", "repo-abc");
  const outside = join(base, "elsewhere");
  for (const d of [join(project, "docs"), worktree, outside]) mkdirSync(d, { recursive: true });
  writeFileSync(join(project, "docs", "report.md"), "# hi");
  writeFileSync(join(worktree, "shot.png"), "png");
  writeFileSync(join(outside, "secret.txt"), "no");
  symlinkSync(join(outside, "secret.txt"), join(worktree, "leak.txt"));
  symlinkSync(join(project, "docs", "report.md"), join(worktree, "ok.md"));
  return { base, project, worktree, outside, roots: [project, worktree] };
};

describe("resolveArtifactPath", () => {
  it("serves files under the project or the worktree, absolute or relative", () => {
    const t = tree();
    expect(resolveArtifactPath(join(t.project, "docs/report.md"), t.roots)).toBe(join(t.project, "docs/report.md"));
    expect(resolveArtifactPath(join(t.worktree, "shot.png"), t.roots)).toBe(join(t.worktree, "shot.png"));
    expect(resolveArtifactPath("docs/report.md", t.roots)).toBe(join(t.project, "docs/report.md"));
    expect(resolveArtifactPath("./shot.png", t.roots)).toBe(join(t.worktree, "shot.png"));
  });
  it("rejects traversal, symlinks that escape, directories and missing files", () => {
    const t = tree();
    expect(resolveArtifactPath(join(t.outside, "secret.txt"), t.roots)).toBeNull();
    expect(resolveArtifactPath("../elsewhere/secret.txt", t.roots)).toBeNull();
    expect(resolveArtifactPath(join(t.project, "..", "elsewhere", "secret.txt"), t.roots)).toBeNull();
    expect(resolveArtifactPath(join(t.worktree, "leak.txt"), t.roots)).toBeNull();
    expect(resolveArtifactPath(join(t.worktree, "ok.md"), t.roots)).toBe(join(t.project, "docs/report.md"));
    expect(resolveArtifactPath(t.project, t.roots)).toBeNull();
    expect(resolveArtifactPath(join(t.project, "docs"), t.roots)).toBeNull();
    expect(resolveArtifactPath(join(t.project, "missing.md"), t.roots)).toBeNull();
    expect(resolveArtifactPath(t.project + "-other/x.md", t.roots)).toBeNull();
    expect(resolveArtifactPath("", t.roots)).toBeNull();
    expect(resolveArtifactPath("/etc/passwd", [])).toBeNull();
  });
  it("derives roots from the project and the task worktree", () => {
    const project = { id: "p", name: "repo", path: "/src/repo" } as never;
    expect(artifactRoots(project, "abc", "/wt")).toEqual(["/src/repo", "/wt/repo-abc"]);
    expect(artifactRoots(null, "abc", "/wt")).toEqual([]);
  });
  it("never serves html as html", () => {
    expect(artifactContentType("a.png")).toBe("image/png");
    expect(artifactContentType("a.html")).toBe("text/plain; charset=utf-8");
    expect(artifactContentType("README")).toBe("text/plain; charset=utf-8");
    expect(artifactContentType("a.zip")).toBe("application/octet-stream");
  });
});

describe("artifact store", () => {
  it("records who added an artifact and when, lets labels change and removes by normalised url", () => {
    const s = new Store(":memory:");
    const t = s.create("human:a", { title: "x" });
    s.addArtifact("agent:1", t.id, "https://GitHub.com/o/r/pull/3/", "PR");
    s.addArtifact("human:a", t.id, "https://github.com/o/r/pull/3", "Fix PR");
    s.addArtifact("agent:1", t.id, "/repo/docs/report.md");
    const [pr, file] = s.artifacts(t.id);
    expect(pr).toMatchObject({ label: "Fix PR", url: "https://GitHub.com/o/r/pull/3/", actor: "agent:1" });
    expect(file).toMatchObject({ label: null, url: "/repo/docs/report.md", actor: "agent:1" });
    expect(pr?.created_at).toBe(s.events(t.id).find((e) => e.kind === "artifact")?.created_at);
    expect(() => s.addArtifact("human:a", t.id, "/path with space.md")).toThrow(/whitespace/);
    s.removeArtifact("human:a", t.id, "https://github.com/o/r/pull/3");
    expect(s.artifacts(t.id).map((a) => a.url)).toEqual(["/repo/docs/report.md"]);
    expect(s.pullRequest(t.id)).toBeNull();
    expect(s.board()[0]?.artifacts.map((a) => a.url)).toEqual(["/repo/docs/report.md"]);
    expect(() => s.removeArtifact("human:a", t.id, "https://nope")).toThrow(/no artifact/);
    s.addArtifact("agent:2", t.id, "https://github.com/o/r/pull/3");
    expect(s.artifacts(t.id).at(-1)).toMatchObject({ url: "https://github.com/o/r/pull/3", label: null, actor: "agent:2" });
  });
});
