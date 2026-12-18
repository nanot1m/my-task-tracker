import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readFileSync, existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { cloneNodeModules } from "../../src/sessions/clone.js";

const darwin = process.platform === "darwin" ? it : it.skip;

const setup = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "tt-clone-")));
  const repo = join(dir, "repo"), cwd = join(dir, "wt");
  for (const d of [repo, cwd]) { mkdirSync(d); writeFileSync(join(d, "package.json"), "{}"); writeFileSync(join(d, "package-lock.json"), "lock"); }
  const mods = join(repo, "node_modules");
  mkdirSync(join(mods, "left-pad"), { recursive: true });
  writeFileSync(join(mods, "left-pad", "index.js"), "module.exports = 1");
  mkdirSync(join(mods, ".bin"));
  symlinkSync("../left-pad/index.js", join(mods, ".bin", "left-pad"));
  mkdirSync(join(mods, ".cache", "vite"), { recursive: true });
  writeFileSync(join(mods, ".cache", "vite", "x"), "stale");
  return { repo, cwd, mods };
};

describe("cloneNodeModules", () => {
  darwin("clones into place, keeping relative links and dropping caches", () => {
    const { repo, cwd } = setup();
    expect(cloneNodeModules(repo, cwd)).toBe(true);
    const local = join(cwd, "node_modules");
    expect(readFileSync(join(local, "left-pad", "index.js"), "utf8")).toBe("module.exports = 1");
    expect(lstatSync(join(local, ".bin", "left-pad")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(local, ".cache"))).toBe(false);
    writeFileSync(join(local, "left-pad", "index.js"), "changed");
    expect(readFileSync(join(repo, "node_modules", "left-pad", "index.js"), "utf8")).toBe("module.exports = 1");
    expect(readdirSync(cwd).filter((n) => n.startsWith(".node_modules"))).toEqual([]);
  });

  it("preserves an existing independent install", () => {
    const { repo, cwd } = setup();
    mkdirSync(join(cwd, "node_modules", "own"), { recursive: true });
    expect(cloneNodeModules(repo, cwd)).toBe(false);
    expect(existsSync(join(cwd, "node_modules", "own"))).toBe(true);
    expect(existsSync(join(cwd, "node_modules", "left-pad"))).toBe(false);
  });

  it("skips installs whose dependency inputs differ", () => {
    const { repo, cwd } = setup();
    writeFileSync(join(cwd, "package-lock.json"), "other");
    expect(cloneNodeModules(repo, cwd)).toBe(false);
    expect(existsSync(join(cwd, "node_modules"))).toBe(false);
  });

  it("rejects installs that link back into the main checkout", () => {
    const { repo, cwd, mods } = setup();
    mkdirSync(join(repo, "packages", "local"), { recursive: true });
    symlinkSync(join(repo, "packages", "local"), join(mods, "local"));
    expect(cloneNodeModules(repo, cwd)).toBe(false);
    expect(existsSync(join(cwd, "node_modules"))).toBe(false);
  });

  it("rejects a source that is itself a symlink", () => {
    const { repo, cwd } = setup();
    const other = join(repo, "..", "elsewhere");
    mkdirSync(other);
    const mods = join(repo, "node_modules");
    const { rmSync } = require("node:fs") as typeof import("node:fs");
    rmSync(mods, { recursive: true });
    symlinkSync(other, mods);
    expect(cloneNodeModules(repo, cwd)).toBe(false);
  });

  it("discards a partial clone when copying fails", () => {
    const { repo, cwd } = setup();
    const failing = (_s: string[], dest: string) => { writeFileSync(join(dest, "partial"), ""); throw new Error("boom"); };
    expect(cloneNodeModules(repo, cwd, failing)).toBe(false);
    expect(existsSync(join(cwd, "node_modules"))).toBe(false);
    expect(readdirSync(cwd).filter((n) => n.startsWith(".node_modules"))).toEqual([]);
  });
});
