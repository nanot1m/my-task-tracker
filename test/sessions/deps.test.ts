import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canReuse, compareFingerprints, depsFingerprint, depsStatus, detectDeps, writeInstalledFingerprint } from "../../src/sessions/deps.js";

const project = (files: Record<string, string>) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "tt-deps-")));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
};

const pkg = (extra: Record<string, unknown> = {}) => JSON.stringify({ name: "x", dependencies: { a: "1.0.0" }, ...extra });

describe("detectDeps", () => {
  it("returns null for non-Node projects", () => {
    expect(detectDeps(project({ "main.go": "package main" }))).toBeNull();
  });

  it("defaults to npm without lockfile or packageManager", () => {
    const spec = detectDeps(project({ "package.json": pkg() }))!;
    expect(spec).toMatchObject({ manager: "npm", version: null, lockfile: null, inputs: ["package.json"] });
  });

  it("infers the manager from the lockfile", () => {
    expect(detectDeps(project({ "package.json": pkg(), "pnpm-lock.yaml": "" }))!.manager).toBe("pnpm");
    expect(detectDeps(project({ "package.json": pkg(), "yarn.lock": "" }))!.manager).toBe("yarn");
    expect(detectDeps(project({ "package.json": pkg(), "npm-shrinkwrap.json": "{}" }))!).toMatchObject({ manager: "npm", lockfile: "npm-shrinkwrap.json" });
  });

  it("reads packageManager with its pinned version and ignores the hash suffix", () => {
    const spec = detectDeps(project({ "package.json": pkg({ packageManager: "pnpm@9.1.0+sha256.abc" }), "pnpm-lock.yaml": "" }))!;
    expect(spec).toMatchObject({ manager: "pnpm", version: "9.1.0", lockfile: "pnpm-lock.yaml" });
  });

  it("rejects an unsupported packageManager", () => {
    expect(() => detectDeps(project({ "package.json": pkg({ packageManager: "bun@1.0.0" }) }))).toThrow(/unsupported packageManager/);
  });

  it("rejects a lockfile that contradicts packageManager", () => {
    expect(() => detectDeps(project({ "package.json": pkg({ packageManager: "pnpm@9.0.0" }), "package-lock.json": "{}" })))
      .toThrow(/declares pnpm but package-lock.json belongs to npm/);
  });

  it("rejects lockfiles from two managers without packageManager", () => {
    expect(() => detectDeps(project({ "package.json": pkg(), "package-lock.json": "{}", "yarn.lock": "" }))).toThrow(/lockfiles for npm and yarn/);
  });

  it("includes rc files and workspace manifests from package.json and pnpm-workspace.yaml", () => {
    const dir = project({
      "package.json": pkg({ workspaces: ["packages/*", "!packages/skip"] }),
      "pnpm-lock.yaml": "",
      ".npmrc": "x=1",
      "pnpm-workspace.yaml": "packages:\n  - 'tools/cli'\n  - \"packages/*\"\nother: 1\n",
      "packages/a/package.json": "{}",
      "packages/skip/package.json": "{}",
      "packages/a/node_modules/dep/package.json": "{}",
      "tools/cli/package.json": "{}",
    });
    expect(detectDeps(dir)!.inputs).toEqual(["package.json", "pnpm-lock.yaml", ".npmrc", "pnpm-workspace.yaml", "packages/a/package.json", "tools/cli/package.json"]);
  });
});

describe("fingerprints", () => {
  it("records manager, node, platform and per-file hashes", () => {
    const dir = project({ "package.json": pkg(), "package-lock.json": "{}" });
    const fp = depsFingerprint(dir, detectDeps(dir)!);
    expect(fp).toMatchObject({ manager: "npm", node: process.version, platform: `${process.platform}-${process.arch}` });
    expect(Object.keys(fp.files)).toEqual(["package.json", "package-lock.json"]);
  });

  it("names what changed", () => {
    const dir = project({ "package.json": pkg(), "package-lock.json": "{}" });
    const before = depsFingerprint(dir, detectDeps(dir)!);
    writeFileSync(join(dir, "package-lock.json"), '{"v":2}');
    const after = depsFingerprint(dir, detectDeps(dir)!);
    expect(compareFingerprints(before, after)).toEqual(["changed: package-lock.json"]);
    expect(compareFingerprints({ ...before, node: "v1.0.0", platform: "sunos-ia32", manager: "yarn" }, after)).toEqual([
      "package manager changed from yarn to npm",
      "Node changed from v1.0.0 to " + process.version,
      `platform changed from sunos-ia32 to ${process.platform}-${process.arch}`,
      "changed: package-lock.json",
    ]);
    expect(compareFingerprints({ ...before, version: "10.0.0" }, before)).toEqual(["npm version changed from 10.0.0 to unpinned"]);
    expect(compareFingerprints(null, after)).toEqual(["no recorded install"]);
  });
});

describe("depsStatus", () => {
  it("skips non-Node projects", () => {
    expect(depsStatus(project({ "README.md": "" }))).toBeNull();
  });

  it("detects a stale install after the lockfile changes", () => {
    const dir = project({ "package.json": pkg(), "package-lock.json": "{}" });
    expect(depsStatus(dir)!.changes).toEqual(["no recorded install"]);
    writeInstalledFingerprint(dir, depsStatus(dir)!.fingerprint);
    expect(depsStatus(dir)!.changes).toEqual([]);
    writeFileSync(join(dir, "package-lock.json"), '{"v":2}');
    expect(depsStatus(dir)!.changes).toEqual(["changed: package-lock.json"]);
  });
});

describe("canReuse", () => {
  it("allows reuse only when the source install matches the target inputs", () => {
    const source = project({ "package.json": pkg(), "package-lock.json": "{}" });
    const target = project({ "package.json": pkg(), "package-lock.json": "{}" });
    expect(canReuse(source, target)).toBe(false);
    mkdirSync(join(source, "node_modules"));
    expect(canReuse(source, target)).toBe(true);
    writeFileSync(join(target, "package-lock.json"), '{"v":2}');
    expect(canReuse(source, target)).toBe(false);
    writeInstalledFingerprint(source, depsStatus(target)!.fingerprint);
    expect(canReuse(source, target)).toBe(true);
    expect(canReuse(source, project({ "main.go": "" }))).toBe(false);
  });
});
