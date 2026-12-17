import { watch, type FSWatcher } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, resolve } from "node:path";
import { gitInfo, gitLog, LOG_PAGE, type GitInfo, type GitLogPage } from "./git.js";

const run = promisify(execFile);

interface Entry<T> { value: T; at: number }

class RepoCache {
  private dirty = true;
  private info: Entry<GitInfo> | null = null;
  private pending: Promise<GitInfo> | null = null;
  private log = new Map<string, Entry<GitLogPage>>();
  private watchers: FSWatcher[] = [];
  private watched = false;
  private quietUntil = 0;

  constructor(private repo: string, private ttl: number) {}

  private async ensureWatch() {
    if (this.watched) return;
    this.watched = true;
    const dirs = await run("git", ["rev-parse", "--git-dir", "--git-common-dir"], { cwd: this.repo })
      .then((r) => r.stdout.split("\n").filter(Boolean).map((d) => resolve(this.repo, d)), () => []);
    const targets = new Set<string>();
    for (const d of dirs) targets.add(d);
    const common = dirs[1] ?? dirs[0];
    if (common) targets.add(join(common, "refs"));
    // `git status` itself rewrites the index; ignore index events caused by our own reads.
    const onChange = (_: string, file: string | null) => {
      if (file && /^index(\.lock)?$/.test(file) && Date.now() < this.quietUntil) return;
      this.invalidate();
    };
    for (const t of targets) {
      try {
        const w = watch(t, { recursive: t.endsWith("refs"), persistent: false }, onChange);
        w.on("error", () => {});
        this.watchers.push(w);
      } catch { /* missing dir (e.g. no refs/ yet) or unsupported platform: TTL still bounds staleness */ }
    }
  }

  invalidate() {
    this.dirty = true;
    this.log.clear();
  }

  private fresh<T>(e: Entry<T> | null | undefined): e is Entry<T> {
    return !!e && !this.dirty && Date.now() - e.at < this.ttl;
  }

  async getInfo(force = false): Promise<GitInfo> {
    await this.ensureWatch();
    if (!force && this.fresh(this.info)) return this.info.value;
    if (this.pending) return this.pending;
    this.dirty = false;
    this.quietUntil = Infinity;
    this.pending = gitInfo(this.repo)
      .then((value) => { this.info = { value, at: Date.now() }; return value; })
      .finally(() => { this.pending = null; this.quietUntil = Date.now() + 300; });
    return this.pending;
  }

  async getLog(skip: number, limit: number): Promise<GitLogPage> {
    await this.ensureWatch();
    const key = `${skip}:${limit}`;
    const hit = this.log.get(key);
    if (hit && Date.now() - hit.at < this.ttl * 20) return hit.value;
    const value = await gitLog(this.repo, skip, limit);
    this.log.set(key, { value, at: Date.now() });
    return value;
  }

  close() {
    for (const w of this.watchers) w.close();
    this.watchers = [];
  }
}

export class GitCache {
  private repos = new Map<string, RepoCache>();
  constructor(private ttl = 3000) {}

  private repo(path: string) {
    let c = this.repos.get(path);
    if (!c) { c = new RepoCache(path, this.ttl); this.repos.set(path, c); }
    return c;
  }

  info(repo: string, force = false) { return this.repo(repo).getInfo(force); }
  log(repo: string, skip = 0, limit = LOG_PAGE) { return this.repo(repo).getLog(Math.max(0, skip), Math.min(Math.max(1, limit), 500)); }
  invalidate(repo: string) { this.repos.get(repo)?.invalidate(); }
  close() { for (const c of this.repos.values()) c.close(); this.repos.clear(); }
}
