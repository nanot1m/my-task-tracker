import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { StoreError } from "./store.js";

const run = promisify(execFile);

export interface GitFile { status: string; path: string }
export interface GitCommit { hash: string; short: string; author: string; date: string; message: string; branches: string[] }
export interface GitInfo {
  branch: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: GitFile[];
  commits: GitCommit[];
}

const SEP = "\u001f";

const git = async (cwd: string, args: string[]) => {
  try {
    return (await run("git", args, { cwd, maxBuffer: 8 << 20 })).stdout.trimEnd();
  } catch (e) {
    const err = e as { stderr?: string; code?: string };
    if (err.code === "ENOENT") throw new StoreError("git is not installed");
    throw new StoreError(`git ${args[0]} failed: ${err.stderr?.trim() || String(e)}`);
  }
};

export const gitInfo = async (repo: string, limit = 100): Promise<GitInfo> => {
  const isRepo = await run("git", ["rev-parse", "--is-inside-work-tree"], { cwd: repo }).then(() => true, () => false);
  if (!isRepo) throw new StoreError(`${repo} is not a git repository`);
  const status = await git(repo, ["status", "--porcelain=v2", "--branch", "-z"]);
  const info: GitInfo = { branch: "", upstream: null, ahead: 0, behind: 0, files: [], commits: [] };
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
  const hasCommits = await run("git", ["rev-parse", "--verify", "--quiet", "HEAD"], { cwd: repo }).then(() => true, () => false);
  if (!hasCommits) return info;
  const log = await git(repo, ["log", "--all", `--max-count=${limit}`, "--date=iso-strict", `--format=%H${SEP}%h${SEP}%an${SEP}%ad${SEP}%s${SEP}%D`]);
  info.commits = log.split("\n").filter(Boolean).map((l) => {
    const [hash = "", short = "", author = "", date = "", message = "", refs = ""] = l.split(SEP);
    const branches = refs.split(", ").map((r) => r.replace(/^HEAD -> /, "")).filter((r) => r && r !== "HEAD" && !r.startsWith("tag: "));
    return { hash, short, author, date, message, branches };
  });
  return info;
};
