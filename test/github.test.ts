import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkDestination, cloneRepo, defaultDestinationDir, ghStatus, listRepos, parseRepo, repoUrl } from "../src/github.js";
import { Store } from "../src/store.js";

vi.setConfig({ testTimeout: 30_000 });

const originalPath = process.env.PATH;
afterEach(() => { process.env.PATH = originalPath; });

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "tt-gh-")));

// A fake gh on PATH: `api user` prints the login, `config get git_protocol` the protocol, `repo clone` runs the given script.
const fakeGh = (opts: { user?: string; protocol?: string; clone?: string; loggedOut?: boolean; repos?: unknown[] } = {}) => {
  const bins = tmp();
  const repos = JSON.stringify(opts.repos ?? []);
  const body = `
case "$1 $2" in
  "api user") ${opts.loggedOut ? 'echo "To get started with GitHub CLI, please run:  gh auth login" >&2; exit 4' : `echo ${opts.user ?? "me"}`};;
  "api user/orgs") echo "";;
  "config get") echo ${opts.protocol ?? "https"};;
  "repo list") echo '${repos}';;
  "repo clone") ${opts.clone ?? 'git init -q "$4" && git -C "$4" remote add origin "$3" && echo "Cloning into $4" >&2'};;
  *) echo "unknown: $*" >&2; exit 1;;
esac`;
  writeFileSync(join(bins, "gh"), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bins, "gh"), 0o755);
  process.env.PATH = `${bins}${delimiter}/usr/bin${delimiter}/bin`;
  return bins;
};

describe("parseRepo", () => {
  it("accepts owner/name and every common GitHub URL form", () => {
    const expected = { owner: "octo-cat", name: "my.repo", host: "github.com" };
    for (const input of [
      "octo-cat/my.repo", " octo-cat/my.repo.git ", "github.com/octo-cat/my.repo",
      "https://github.com/octo-cat/my.repo", "https://github.com/octo-cat/my.repo.git", "https://github.com/octo-cat/my.repo/tree/main/src?x=1#readme",
      "git@github.com:octo-cat/my.repo.git", "ssh://git@github.com/octo-cat/my.repo.git", "https://user@github.com:443/octo-cat/my.repo",
    ]) expect(parseRepo(input), input).toEqual(expected);
    expect(parseRepo("https://ghe.corp.com/team/tool")).toEqual({ owner: "team", name: "tool", host: "ghe.corp.com" });
    expect(parseRepo("git@ghe.corp.com:team/tool.git").host).toBe("ghe.corp.com");
  });

  it("rejects malformed input", () => {
    expect(() => parseRepo("")).toThrow(/required/);
    expect(() => parseRepo("just-a-name")).toThrow(/expected owner\/name/);
    expect(() => parseRepo("https://github.com/only-owner")).toThrow(/expected owner\/name/);
    expect(() => parseRepo("-bad/name")).toThrow(/invalid repository/);
    expect(() => parseRepo("owner/..")).toThrow(/invalid repository/);
    expect(() => parseRepo("owner/na me")).toThrow(/invalid repository/);
  });

  it("builds ssh and https clone urls", () => {
    const ref = parseRepo("octo/repo");
    expect(repoUrl(ref, "ssh")).toBe("git@github.com:octo/repo.git");
    expect(repoUrl(ref, "https")).toBe("https://github.com/octo/repo.git");
  });
});

describe("checkDestination", () => {
  it("defaults to the parent of the last project, else ~/dev", () => {
    const h = tmp();
    mkdirSync(join(h, "work", "a"), { recursive: true });
    expect(defaultDestinationDir([], h)).toBe(join(h, "dev"));
    const projects = [{ path: join(h, "work", "a"), created_at: "2026-01-02" }, { path: "/gone/b", created_at: "2026-01-03" }] as never[];
    expect(defaultDestinationDir(projects, h)).toBe(join(h, "work"));
  });

  it("reports missing parents, free targets, existing folders and registered projects", async () => {
    const h = tmp();
    mkdirSync(join(h, "dev"));
    const ref = parseRepo("octo/repo");
    expect(await checkDestination("", ref, [], h)).toMatchObject({ error: /required/ });
    expect(await checkDestination(join(h, "nope"), ref, [], h)).toMatchObject({ exists: false, error: expect.stringMatching(/does not exist/) });
    expect(await checkDestination("~/dev", ref, [], h)).toEqual({ path: join(h, "dev", "repo"), exists: false, inspection: null, error: null });
    mkdirSync(join(h, "dev", "repo"));
    expect(await checkDestination("~/dev", ref, [], h)).toMatchObject({ exists: false, error: null });
    writeFileSync(join(h, "dev", "repo", "x"), "");
    const taken = await checkDestination("~/dev", ref, [], h);
    expect(taken).toMatchObject({ exists: true, error: `${join(h, "dev", "repo")} already exists`, inspection: { git: false } });
    const store = new Store(":memory:");
    store.addProject("repo", join(h, "dev", "repo"));
    expect((await checkDestination("~/dev", ref, store.projects(), h)).error).toMatch(/already registered as repo/);
  });
});

describe("ghStatus", () => {
  it("names the fix when gh is missing or logged out and reads the git protocol", async () => {
    process.env.PATH = tmp();
    expect(await ghStatus()).toMatchObject({ ok: false, installed: false, fix: "brew install gh" });
    fakeGh({ loggedOut: true });
    expect(await ghStatus()).toMatchObject({ ok: false, installed: true, loggedIn: false, fix: "gh auth login" });
    fakeGh({ user: "octo", protocol: "ssh" });
    expect(await ghStatus()).toEqual({ ok: true, installed: true, loggedIn: true, user: "octo", protocol: "ssh", fix: null });
  });

  it("lists repositories newest first with owner and privacy", async () => {
    fakeGh({ repos: [
      { nameWithOwner: "me/old", owner: { login: "me" }, name: "old", description: "", isPrivate: false, isFork: false, defaultBranchRef: { name: "main" }, pushedAt: "2025-01-01T00:00:00Z" },
      { nameWithOwner: "me/new", owner: { login: "me" }, name: "new", description: "fresh", isPrivate: true, isFork: true, defaultBranchRef: null, pushedAt: "2026-01-01T00:00:00Z" },
    ] });
    expect(await listRepos()).toEqual([
      { nameWithOwner: "me/new", owner: "me", name: "new", description: "fresh", private: true, fork: true, defaultBranch: null, pushedAt: "2026-01-01T00:00:00Z" },
      { nameWithOwner: "me/old", owner: "me", name: "old", description: null, private: false, fork: false, defaultBranch: "main", pushedAt: "2025-01-01T00:00:00Z" },
    ]);
  });
});

describe("cloneRepo", () => {
  it("clones over the configured protocol, streams output and detects branch and package manager", async () => {
    const h = tmp();
    mkdirSync(join(h, "dev"));
    fakeGh({ protocol: "ssh", clone: 'git init -q -b main "$4" && git -C "$4" remote add origin "$3" && echo "{}" > "$4/package.json" && echo "" > "$4/pnpm-lock.yaml" && echo "Cloning into $4..." >&2 && echo "Receiving objects: 100%" >&2' });
    const events: unknown[] = [];
    const r = await cloneRepo("https://github.com/octo/repo", { dir: "~/dev", projects: [], home: h, onEvent: (e) => events.push(e) });
    expect(r).toEqual({ path: join(h, "dev", "repo"), branch: "main", remote: "git@github.com:octo/repo.git", manager: "pnpm", install: null });
    expect(events[0]).toEqual({ type: "status", message: `cloning git@github.com:octo/repo.git into ${join(h, "dev", "repo")}` });
    expect(events).toContainEqual({ type: "output", line: "Receiving objects: 100%" });
    expect(events.at(-1)).toMatchObject({ type: "done", manager: "pnpm" });
  });

  it("fails before cloning when gh is missing or logged out, or the destination is taken", async () => {
    const h = tmp();
    mkdirSync(join(h, "dev", "repo", "stuff"), { recursive: true });
    process.env.PATH = tmp();
    await expect(cloneRepo("octo/repo", { dir: "~/dev", projects: [], home: h })).rejects.toMatchObject({ message: "gh is not installed", fix: "brew install gh" });
    fakeGh({ loggedOut: true });
    await expect(cloneRepo("octo/repo", { dir: "~/dev", projects: [], home: h })).rejects.toMatchObject({ message: "gh is not logged in", fix: "gh auth login" });
    fakeGh();
    await expect(cloneRepo("octo/repo", { dir: "~/dev", projects: [], home: h })).rejects.toThrow(/already exists/);
    await expect(cloneRepo("octo/other", { dir: "~/missing", projects: [], home: h })).rejects.toThrow(/does not exist/);
  });

  it("reports stderr and removes the partial clone when gh fails", async () => {
    const h = tmp();
    mkdirSync(join(h, "dev"));
    fakeGh({ clone: 'mkdir -p "$4/.git" && echo "Cloning into..." >&2 && echo "fatal: repository not found" >&2 && exit 128' });
    await expect(cloneRepo("octo/repo", { dir: "~/dev", projects: [], home: h })).rejects.toThrow(/clone failed \(exit 128\):\nCloning into...\nfatal: repository not found/);
    expect(existsSync(join(h, "dev", "repo"))).toBe(false);
  });
});
