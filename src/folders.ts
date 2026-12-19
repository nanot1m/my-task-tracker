import { execFile } from "node:child_process";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { StoreError } from "./store/types.js";
import type { Project } from "./store/types.js";

const run = promisify(execFile);

export interface FolderEntry { name: string; path: string; git: boolean; hidden: boolean }
export interface FolderListing { path: string; parent: string | null; crumbs: { name: string; path: string }[]; entries: FolderEntry[]; roots: { name: string; path: string }[] }
export interface PathInspection {
  path: string;
  exists: boolean;
  directory: boolean;
  git: boolean;
  registered: { id: string; name: string } | null;
  branch: string | null;
  remote: string | null;
  error: string | null;
}

const COMMON_ROOTS = ["/Volumes", "/mnt", "/home", "/Users", "/opt", "/srv", "/workspace", "/workspaces"];

const real = (p: string): string | null => { try { return realpathSync(p); } catch { return null; } };
const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };

export const browseRoots = (home = homedir()) => {
  const roots = [{ name: "Home", path: home }];
  for (const r of COMMON_ROOTS) if (isDir(r) && real(r) !== real(home)) roots.push({ name: r, path: r });
  return roots;
};

// Paths are compared after realpath so symlinks cannot escape a root; the home folder itself is always allowed.
export const withinRoots = (target: string, home = homedir()) => {
  const resolved = real(resolve(target));
  if (!resolved) return false;
  return browseRoots(home).some((r) => { const root = real(r.path); return root !== null && (resolved === root || resolved.startsWith(root.endsWith("/") ? root : `${root}/`)); });
};

export const listFolders = (requested: string | undefined, opts: { hidden?: boolean; query?: string; home?: string } = {}): FolderListing => {
  const home = opts.home ?? homedir();
  const roots = browseRoots(home);
  const path = resolve((requested?.trim() || home).replace(/^~(?=\/|$)/, home));
  if (!withinRoots(path, home)) throw new StoreError(`access denied: ${path} is outside the browsable roots`);
  if (!isDir(path)) throw new StoreError(`${path} is not a directory`);
  const q = opts.query?.trim().toLowerCase();
  let names: string[];
  try { names = readdirSync(path); } catch { throw new StoreError(`cannot read ${path}`); }
  const entries = names
    .filter((n) => (opts.hidden || !n.startsWith(".")) && (!q || n.toLowerCase().includes(q)))
    .map((n) => join(path, n))
    .filter(isDir)
    .map((p) => ({ name: basename(p), path: p, git: existsSync(join(p, ".git")), hidden: basename(p).startsWith(".") }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const crumbs: { name: string; path: string }[] = [];
  for (let p = path; ; p = dirname(p)) {
    crumbs.unshift({ name: p === "/" ? "/" : basename(p), path: p });
    if (p === "/" || dirname(p) === p) break;
  }
  return { path, parent: path === "/" ? null : dirname(path), crumbs, entries, roots };
};

const git = (cwd: string, args: string[]) => run("git", args, { cwd }).then((r) => r.stdout.trim(), () => null);

export const inspectPath = async (requested: string, projects: Project[], home = homedir()): Promise<PathInspection> => {
  const path = resolve(requested.trim().replace(/^~(?=\/|$)/, home));
  const out: PathInspection = { path, exists: false, directory: false, git: false, registered: null, branch: null, remote: null, error: null };
  if (!requested.trim()) return { ...out, error: "path is required" };
  out.exists = existsSync(path);
  if (!out.exists) return { ...out, error: `${path} does not exist` };
  out.directory = isDir(path);
  if (!out.directory) return { ...out, error: `${path} is not a directory` };
  const resolved = real(path);
  const taken = projects.find((p) => p.path === path || real(p.path) === resolved);
  if (taken) out.registered = { id: taken.id, name: taken.name };
  const top = await git(path, ["rev-parse", "--show-toplevel"]);
  out.git = top !== null && real(top) === resolved;
  if (!out.git) {
    out.error = top !== null ? `${path} is inside the repository at ${top}; pick its root` : `${path} is not a git repository`;
    return out;
  }
  const head = await git(path, ["symbolic-ref", "--short", "HEAD"]);
  const originHead = await git(path, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  out.branch = originHead?.replace(/^origin\//, "") ?? head;
  out.remote = await git(path, ["remote", "get-url", "origin"]);
  if (out.registered) out.error = `already registered as ${out.registered.name}`;
  return out;
};

export const gitInit = async (requested: string, projects: Project[]): Promise<PathInspection> => {
  const before = await inspectPath(requested, projects);
  if (!before.exists || !before.directory) throw new StoreError(before.error ?? "invalid path");
  if (before.git) return before;
  if (before.error?.includes("inside the repository")) throw new StoreError(before.error);
  try { await run("git", ["init", "-q"], { cwd: before.path }); } catch (e) { throw new StoreError(`git init failed: ${(e as { stderr?: string }).stderr?.trim() || String(e)}`); }
  return inspectPath(requested, projects);
};
