import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { StoreError } from "./store.js";

const run = promisify(execFile);

export interface GitFile { status: string; path: string }
export interface GitCommit { hash: string; short: string; author: string; date: string; message: string; branches: string[] }
export interface GitLogPage { commits: GitCommit[]; hasMore: boolean }
export interface GitInfo {
  branch: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: GitFile[];
  commits: GitCommit[];
  branches: string[];
  stashes: number;
  hasMore: boolean;
}

export const LOG_PAGE = 50;

export const GIT_ACTIONS = ["fetch", "pull", "checkout", "branch", "stash", "stash-pop", "discard"] as const;
export type GitAction = (typeof GIT_ACTIONS)[number];
export interface GitActionInput { branch?: string; path?: string; message?: string }

const SEP = "\u001f";

const git = async (cwd: string, args: string[]) => {
  try {
    const r = await run("git", args, { cwd, maxBuffer: 8 << 20 });
    return `${r.stdout}${r.stderr}`.trimEnd();
  } catch (e) {
    const err = e as { stderr?: string; code?: string };
    if (err.code === "ENOENT") throw new StoreError("git is not installed");
    throw new StoreError(`git ${args[0]} failed: ${err.stderr?.trim() || String(e)}`);
  }
};

const assertRepo = async (repo: string) => {
  const isRepo = await run("git", ["rev-parse", "--is-inside-work-tree"], { cwd: repo }).then(() => true, () => false);
  if (!isRepo) throw new StoreError(`${repo} is not a git repository`);
};

export const gitLog = async (repo: string, skip = 0, limit = LOG_PAGE): Promise<GitLogPage> => {
  await assertRepo(repo);
  const hasCommits = await run("git", ["rev-parse", "--verify", "--quiet", "HEAD"], { cwd: repo }).then(() => true, () => false);
  if (!hasCommits) return { commits: [], hasMore: false };
  const log = await git(repo, ["log", "--all", `--skip=${skip}`, `--max-count=${limit + 1}`, "--date=iso-strict", `--format=%H${SEP}%h${SEP}%an${SEP}%ad${SEP}%s${SEP}%D`]);
  const commits = log.split("\n").filter(Boolean).map((l) => {
    const [hash = "", short = "", author = "", date = "", message = "", refs = ""] = l.split(SEP);
    const branches = refs.split(", ").map((r) => r.replace(/^HEAD -> /, "")).filter((r) => r && r !== "HEAD" && !r.startsWith("tag: "));
    return { hash, short, author, date, message, branches };
  });
  return { commits: commits.slice(0, limit), hasMore: commits.length > limit };
};

export const gitInfo = async (repo: string, limit = LOG_PAGE): Promise<GitInfo> => {
  await assertRepo(repo);
  const status = await git(repo, ["status", "--porcelain=v2", "--branch", "-z"]);
  const info: GitInfo = { branch: "", upstream: null, ahead: 0, behind: 0, files: [], commits: [], branches: [], stashes: 0, hasMore: false };
  const entries = status.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const line = entries[i]!;
    if (line.startsWith("# branch.head ")) info.branch = line.slice(14);
    else if (line.startsWith("# branch.upstream ")) info.upstream = line.slice(18);
    else if (line.startsWith("# branch.ab ")) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) { info.ahead = Number(m[1]); info.behind = Number(m[2]); }
    } else if (line.startsWith("1 ") || line.startsWith("u ")) {
      const parts = line.split(" ");
      info.files.push({ status: parts[1]!, path: parts.slice(line.startsWith("1 ") ? 8 : 10).join(" ") });
    } else if (line.startsWith("2 ")) {
      const parts = line.split(" ");
      info.files.push({ status: parts[1]!, path: `${entries[++i]} → ${parts.slice(9).join(" ")}` });
    } else if (line.startsWith("? ")) info.files.push({ status: "??", path: line.slice(2) });
  }
  const local = (await git(repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])).split("\n").filter(Boolean);
  const remotes = (await git(repo, ["remote"])).split("\n").filter(Boolean);
  const remote = (await git(repo, ["for-each-ref", "--format=%(refname:short)", "refs/remotes"])).split("\n").filter(Boolean)
    .filter((r) => !r.endsWith("/HEAD"))
    .map((r) => { const rm = remotes.find((n) => r.startsWith(`${n}/`)); return rm ? r.slice(rm.length + 1) : r; });
  info.branches = [...new Set([...local, ...remote])].sort();
  info.stashes = (await git(repo, ["stash", "list"])).split("\n").filter(Boolean).length;
  if (limit > 0) ({ commits: info.commits, hasMore: info.hasMore } = await gitLog(repo, 0, limit));
  return info;
};

const validBranch = async (repo: string, name: string) => {
  const n = name.trim();
  if (!n) throw new StoreError("branch name is required");
  await run("git", ["check-ref-format", "--branch", n], { cwd: repo }).catch(() => { throw new StoreError(`invalid branch name: ${n}`); });
  return n;
};

const isDirty = (info: GitInfo) => info.files.some((f) => f.status !== "??");

export const gitAction = async (repo: string, action: GitAction, input: GitActionInput): Promise<string> => {
  const info = await gitInfo(repo, 0);
  switch (action) {
    case "fetch": return (await git(repo, ["fetch", "--prune"])) || "fetched";
    case "pull": {
      if (!info.upstream) throw new StoreError(`pull refused: ${info.branch} has no upstream branch`);
      if (isDirty(info)) throw new StoreError("pull refused: working tree has uncommitted changes (stash or discard them first)");
      await git(repo, ["fetch"]);
      const fresh = await gitInfo(repo, 0);
      if (fresh.ahead > 0 && fresh.behind > 0) throw new StoreError(`pull refused: ${fresh.branch} has diverged from ${fresh.upstream} (${fresh.ahead} ahead, ${fresh.behind} behind); fast-forward is not possible`);
      if (fresh.behind === 0) return "Already up to date.";
      return git(repo, ["pull", "--ff-only"]);
    }
    case "checkout": {
      const name = await validBranch(repo, input.branch ?? "");
      if (!info.branches.includes(name)) throw new StoreError(`unknown branch: ${name}`);
      return (await git(repo, ["checkout", name])) || `Switched to branch '${name}'`;
    }
    case "branch": {
      const name = await validBranch(repo, input.branch ?? "");
      if (info.branches.includes(name)) throw new StoreError(`branch ${name} already exists`);
      return (await git(repo, ["checkout", "-b", name])) || `Switched to a new branch '${name}'`;
    }
    case "stash": {
      if (info.files.length === 0) throw new StoreError("nothing to stash: working tree is clean");
      const message = (input.message ?? "").trim();
      return git(repo, ["stash", "push", "-u", ...(message ? ["-m", message] : [])]);
    }
    case "stash-pop": {
      if (info.stashes === 0) throw new StoreError("no stash entries to pop");
      return git(repo, ["stash", "pop"]);
    }
    case "discard": {
      const file = info.files.find((f) => f.path === input.path);
      if (!file) throw new StoreError(`${input.path ?? ""} has no changes to discard`);
      const [from, to] = file.path.split(" → ");
      if (file.status === "??") await git(repo, ["clean", "-f", "--", file.path]);
      else if (to) {
        await git(repo, ["restore", "--staged", "--", from!, to]);
        await git(repo, ["restore", "--worktree", "--", from!]);
        await git(repo, ["clean", "-f", "--", to]);
      } else if (file.status.startsWith("A")) {
        await git(repo, ["restore", "--staged", "--", file.path]);
        await git(repo, ["clean", "-f", "--", file.path]);
      } else await git(repo, ["restore", "--staged", "--worktree", "--", file.path]);
      return `Discarded changes to ${file.path}`;
    }
  }
};

export const githubSlug = (origin: string): string | null =>
  /^(?:git@github\.com:|https:\/\/github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(origin.trim())?.[1] ?? null;

export const repoSlug = (repo: string): Promise<string | null> =>
  run('git', ['remote', 'get-url', 'origin'], { cwd: repo, timeout: 10000 }).then((r) => githubSlug(r.stdout), () => null);

// Resolve only the server-owned task ref. Never diff the project's unrelated checkout.
export async function taskChanges(repo: string, id: string) {
  const branch = 'task/' + id;
  const ref = 'refs/heads/' + branch;
  const read = async (...args: string[]) => (await run('git', args, { cwd: repo, timeout: 10000, maxBuffer: 2 << 20 })).stdout.trimEnd();
  if (!await read('rev-parse', '--verify', ref).catch(() => null)) return null;
  const origin = await read('remote', 'get-url', 'origin').catch(() => '');
  const slug = githubSlug(origin);
  const url = slug ? 'https://github.com/' + slug + '/tree/' + branch : null;
  try {
    const base = await read('symbolic-ref', 'refs/remotes/origin/HEAD').catch(async () =>
      await read('rev-parse', '--verify', 'refs/heads/main').then(() => 'refs/heads/main', () => 'refs/heads/master'));
    const fork = await read('merge-base', base, ref);
    const trees = (await read('worktree', 'list', '--porcelain', '-z')).split('\0\0');
    const tree = trees.find(t => t.split('\0').includes('branch ' + ref));
    const cwd = tree?.split('\0')[0]?.slice('worktree '.length);
    const diff = await read(...(cwd ? ['-C', cwd] : []), 'diff', '--no-ext-diff', '--no-textconv', '--no-color', fork, ...(cwd ? [] : [ref]), '--');
    return { branch, url, base: base.split('/').pop(), diff };
  } catch {
    return { branch, url, error: 'Cannot compare this branch. Check the base branch and the 2 MiB diff limit.' };
  }
}
