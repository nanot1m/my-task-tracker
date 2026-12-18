import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { join, relative, isAbsolute, sep } from "node:path";

export type Cloner = (sources: string[], dest: string) => void;

const LOCKFILES = ["package.json", "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", ".npmrc"];
const STALE = new Set([".cache", ".vite", ".vite-temp"]);

const read = (p: string) => { try { return readFileSync(p); } catch { return null; } };

const sameInputs = (repo: string, cwd: string) => read(join(repo, "package.json")) !== null && LOCKFILES.every((f) => {
  const a = read(join(repo, f)), b = read(join(cwd, f));
  return a === null ? b === null : b !== null && a.equals(b);
});

const inside = (dir: string, p: string) => { const r = relative(dir, p); return r === "" || (!r.startsWith(`..${sep}`) && r !== ".." && !isAbsolute(r)); };

// A symlink that resolves into the main checkout (npm link, file: deps) would let the
// agent edit the main checkout through the clone, so such installs are never cloned.
const linksIntoRepo = (mods: string, repo: string) => {
  const check = (dir: string): boolean => readdirSync(dir, { withFileTypes: true }).some((e) => {
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) {
      let target: string;
      try { target = realpathSync(p); } catch { return true; }
      return inside(repo, target) && !inside(mods, target);
    }
    return e.isDirectory() && (e.name.startsWith("@") || e.name === ".bin") && check(p);
  });
  return check(mods);
};

const sameVolume = (a: string, b: string) => { try { return statSync(a).dev === statSync(b).dev; } catch { return false; } };

const cpClone: Cloner = (sources, dest) => { execFileSync("cp", ["-c", "-R", ...sources, dest], { stdio: "pipe" }); };

// Clones repo/node_modules into cwd/node_modules via APFS copy-on-write. Returns false when
// the worktree already has its own install or cloning is unavailable, so the caller installs.
export const cloneNodeModules = (repo: string, cwd: string, clone: Cloner = cpClone): boolean => {
  const source = join(repo, "node_modules"), target = join(cwd, "node_modules");
  if (lstatSync(target, { throwIfNoEntry: false })) return false;
  if (process.platform !== "darwin" || !lstatSync(source, { throwIfNoEntry: false })?.isDirectory()) return false;
  if (lstatSync(source).isSymbolicLink() || !sameVolume(source, cwd) || !sameInputs(repo, cwd) || linksIntoRepo(source, repo)) return false;
  const entries = readdirSync(source).filter((n) => !STALE.has(n)).map((n) => join(source, n));
  const tmp = join(cwd, `.node_modules.clone-${process.pid}-${Date.now()}`);
  try {
    mkdirSync(tmp);
    if (entries.length) clone(entries, tmp);
    renameSync(tmp, target);
    return true;
  } catch {
    rmSync(tmp, { recursive: true, force: true });
    return false;
  }
};
