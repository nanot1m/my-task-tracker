import { execFile, spawn } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { inspectPath, type PathInspection } from "./folders.js";
import { depsStatus, type DepsStatus } from "./sessions/deps.js";
import { installDeps, type InstallResult } from "./sessions/install.js";
import { StoreError } from "./store/types.js";
import type { Project } from "./store/types.js";
import { resolveTool } from "./tools.js";

const run = promisify(execFile);

export interface RepoRef { owner: string; name: string; host: string }
export interface GhRepo { nameWithOwner: string; owner: string; name: string; description: string | null; private: boolean; fork: boolean; defaultBranch: string | null; pushedAt: string | null }
export interface GhStatus { ok: boolean; installed: boolean; loggedIn: boolean; user: string | null; protocol: "ssh" | "https"; fix: string | null }
export interface Destination { path: string; exists: boolean; inspection: PathInspection | null; error: string | null }
export type CloneEvent =
  | { type: "status"; message: string }
  | { type: "output"; line: string }
  | { type: "done"; path: string; branch: string | null; remote: string | null; manager: string | null }
  | { type: "install"; result: InstallResult }
  | { type: "error"; message: string; fix?: string };

const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const REPO = /^[A-Za-z0-9_.-]+$/;

// Accepts owner/name, https://host/owner/name(.git), ssh git@host:owner/name(.git) and ssh://git@host/owner/name forms.
export const parseRepo = (input: string): RepoRef => {
  const raw = input.trim();
  if (!raw) throw new StoreError("repository is required");
  let host = "github.com";
  let path: string;
  let m: RegExpExecArray | null;
  if ((m = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(raw))) { host = m[1]!; path = m[2]!; }
  else if ((m = /^[^@\s]+@([^:/\s]+):(.+)$/.exec(raw))) { host = m[1]!; path = m[2]!; }
  else if ((m = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+)\/(.+)$/i.exec(raw))) { host = m[1]!; path = m[2]!; }
  else path = raw;
  const parts = path.replace(/^\/+/, "").replace(/[?#].*$/, "").split("/").filter(Boolean);
  if (parts.length < 2) throw new StoreError(`cannot parse repository from ${JSON.stringify(input)}; expected owner/name or a GitHub URL`);
  const owner = parts[0]!;
  const name = parts[1]!.replace(/\.git$/i, "").replace(/\/+$/, "");
  if (!NAME.test(owner) || !REPO.test(name) || name === "." || name === "..") throw new StoreError(`invalid repository ${owner}/${name}`);
  return { owner, name, host: host.toLowerCase() };
};

export const repoUrl = (ref: RepoRef, protocol: "ssh" | "https") =>
  protocol === "ssh" ? `git@${ref.host}:${ref.owner}/${ref.name}.git` : `https://${ref.host}/${ref.owner}/${ref.name}.git`;

const GH_INSTALL = "brew install gh";
const GH_LOGIN = "gh auth login";

const gh = async (args: string[], opts: { cwd?: string; timeout?: number } = {}) => {
  try {
    return (await run("gh", args, { cwd: opts.cwd, timeout: opts.timeout ?? 30_000, maxBuffer: 8 << 20, env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } })).stdout;
  } catch (e) {
    const err = e as { stderr?: string; stdout?: string; code?: string | number };
    if (err.code === "ENOENT") throw new StoreError(`gh is not installed; run: ${GH_INSTALL}`);
    const msg = (err.stderr?.trim() || err.stdout?.trim() || String(e));
    if (/not logged in|auth login|authentication|gh auth/i.test(msg)) throw new StoreError(`gh is not logged in; run: ${GH_LOGIN}`);
    throw new StoreError(msg.split("\n").filter(Boolean).at(-1) ?? "gh failed");
  }
};

export const ghStatus = async (): Promise<GhStatus> => {
  const out: GhStatus = { ok: false, installed: !!resolveTool("gh"), loggedIn: false, user: null, protocol: "https", fix: null };
  if (!out.installed) return { ...out, fix: GH_INSTALL };
  try {
    out.user = (await gh(["api", "user", "--jq", ".login"])).trim() || null;
    out.loggedIn = true;
  } catch (e) {
    const msg = (e as Error).message;
    return { ...out, fix: /not logged in/.test(msg) ? GH_LOGIN : msg };
  }
  const proto = await gh(["config", "get", "git_protocol"]).then((s) => s.trim(), () => "");
  out.protocol = proto === "ssh" ? "ssh" : "https";
  out.ok = true;
  return out;
};

const REPO_FIELDS = "nameWithOwner,owner,name,description,isPrivate,isFork,defaultBranchRef,pushedAt";

export const listRepos = async (opts: { limit?: number } = {}): Promise<GhRepo[]> => {
  const raw = await gh(["repo", "list", "--limit", String(opts.limit ?? 200), "--json", REPO_FIELDS], { timeout: 60_000 });
  const mine = JSON.parse(raw) as Record<string, unknown>[];
  const orgs = (await gh(["api", "user/orgs", "--paginate", "--jq", ".[].login"]).catch(() => "")).split("\n").map((s) => s.trim()).filter(Boolean);
  const others = await Promise.all(orgs.map((o) => gh(["repo", "list", o, "--limit", String(opts.limit ?? 200), "--json", REPO_FIELDS], { timeout: 60_000 }).then((r) => JSON.parse(r) as Record<string, unknown>[], () => [])));
  const seen = new Set<string>();
  return [...mine, ...others.flat()].map(toRepo).filter((r) => !seen.has(r.nameWithOwner) && seen.add(r.nameWithOwner)).sort((a, b) => (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""));
};

const toRepo = (r: Record<string, unknown>): GhRepo => ({
  nameWithOwner: String(r.nameWithOwner ?? ""),
  owner: String((r.owner as { login?: string } | undefined)?.login ?? String(r.nameWithOwner ?? "").split("/")[0] ?? ""),
  name: String(r.name ?? ""),
  description: typeof r.description === "string" && r.description ? r.description : null,
  private: r.isPrivate === true,
  fork: r.isFork === true,
  defaultBranch: (r.defaultBranchRef as { name?: string } | null | undefined)?.name ?? null,
  pushedAt: typeof r.pushedAt === "string" ? r.pushedAt : null,
});

export const defaultDestinationDir = (projects: Project[], home = homedir()) => {
  const recent = [...projects].sort((a, b) => b.created_at.localeCompare(a.created_at)).map((p) => dirname(p.path)).find(existsSync);
  return recent ?? join(home, "dev");
};

const expand = (p: string, home: string) => resolve(p.trim().replace(/^~(?=\/|$)/, home));

const isEmptyDir = (p: string) => { try { return readdirSync(p).length === 0; } catch { return false; } };

// The clone target is <dir>/<name>; an existing non-empty folder is reported so the caller can offer to register it instead.
export const checkDestination = async (dir: string, ref: RepoRef, projects: Project[], home = homedir()): Promise<Destination> => {
  if (!dir.trim()) return { path: "", exists: false, inspection: null, error: "destination folder is required" };
  const parent = expand(dir, home);
  const path = join(parent, ref.name);
  if (!existsSync(parent)) return { path, exists: false, inspection: null, error: `${parent} does not exist` };
  if (!existsSync(path) || isEmptyDir(path)) return { path, exists: false, inspection: null, error: null };
  const inspection = await inspectPath(path, projects, home);
  return { path, exists: true, inspection, error: inspection.registered ? `${path} is already registered as ${inspection.registered.name}` : `${path} already exists` };
};

const trimLines = (buf: string) => buf.split(/\r?\n|\r/).map((l) => l.trim()).filter(Boolean);

export interface CloneOptions { dir: string; install?: boolean; projects: Project[]; home?: string; onEvent?: (e: CloneEvent) => void; signal?: AbortSignal }
export interface CloneResult { path: string; branch: string | null; remote: string | null; manager: string | null; install: InstallResult | null }

export const cloneRepo = async (input: string, opts: CloneOptions): Promise<CloneResult> => {
  const emit = (e: CloneEvent) => opts.onEvent?.(e);
  const ref = parseRepo(input);
  const status = await ghStatus();
  if (!status.ok) throw Object.assign(new StoreError(status.installed ? "gh is not logged in" : "gh is not installed"), { fix: status.fix });
  const dest = await checkDestination(opts.dir, ref, opts.projects, opts.home);
  if (dest.error) throw new StoreError(dest.error);
  const url = repoUrl(ref, status.protocol);
  emit({ type: "status", message: `cloning ${url} into ${dest.path}` });
  const created = !existsSync(dest.path);
  await new Promise<void>((done, fail) => {
    const child = spawn("gh", ["repo", "clone", url, dest.path, "--", "--progress"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1", GIT_TERMINAL_PROMPT: "0" } });
    let stderr = "";
    const onData = (d: Buffer) => { const s = d.toString(); stderr = (stderr + s).slice(-16_384); for (const line of trimLines(s)) emit({ type: "output", line }); };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    const abort = () => child.kill("SIGTERM");
    opts.signal?.addEventListener("abort", abort, { once: true });
    child.on("error", (e) => fail(new StoreError((e as NodeJS.ErrnoException).code === "ENOENT" ? `gh is not installed; run: ${GH_INSTALL}` : e.message)));
    child.on("close", (code, signal) => {
      opts.signal?.removeEventListener("abort", abort);
      if (code === 0) return done();
      if (created || isEmptyDir(dest.path)) rmSync(dest.path, { recursive: true, force: true });
      const tail = trimLines(stderr).filter((l) => !/^(Receiving|Resolving|Counting|Compressing|remote: (Counting|Compressing|Total|Enumerating))/.test(l)).slice(-8).join("\n");
      fail(new StoreError(code === null ? `clone ${signal === "SIGTERM" ? "cancelled" : "killed"}` : `clone failed (exit ${code})${tail ? `:\n${tail}` : ""}`));
    });
  });
  const info = await inspectPath(dest.path, opts.projects, opts.home);
  let deps: DepsStatus | null = null;
  try { deps = depsStatus(dest.path); } catch (e) { emit({ type: "status", message: (e as Error).message }); }
  const result: CloneResult = { path: info.path, branch: info.branch, remote: info.remote, manager: deps?.spec.manager ?? null, install: null };
  emit({ type: "done", ...result });
  if (opts.install && deps) {
    emit({ type: "status", message: `installing dependencies with ${deps.spec.manager}` });
    result.install = await installDeps(dest.path, deps).done;
    emit({ type: "install", result: result.install });
  }
  return result;
};
