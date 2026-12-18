import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { depsStatus } from "../../src/sessions/deps.js";
import { installCommand, installDeps } from "../../src/sessions/install.js";

const project = (files: Record<string, string>) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "tt-install-")));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
};

const fakeBin = (dir: string, name: string, body: string) => {
  const bin = join(dir, name);
  writeFileSync(bin, `#!/bin/sh\n${body}\n`);
  chmodSync(bin, 0o755);
  return bin;
};

const pkg = (extra: Record<string, unknown> = {}) => JSON.stringify({ name: "x", ...extra });
const originalPath = process.env.PATH;
afterEach(() => { process.env.PATH = originalPath; });

describe("installCommand", () => {
  it("freezes the lockfile for each manager and falls back to a plain install without one", () => {
    process.env.PATH = "/nonexistent";
    const cmd = (files: Record<string, string>) => installCommand(...[project(files)].map((d) => [d, depsStatus(d)!] as const)[0]!);
    expect(cmd({ "package.json": pkg(), "package-lock.json": "{}" })).toEqual(["npm", ["ci", "--no-audit", "--no-fund", "--prefer-offline"]]);
    expect(cmd({ "package.json": pkg() })).toEqual(["npm", ["install", "--no-audit", "--no-fund", "--prefer-offline"]]);
    expect(cmd({ "package.json": pkg(), "pnpm-lock.yaml": "" })).toEqual(["pnpm", ["install", "--frozen-lockfile", "--prefer-offline"]]);
    expect(cmd({ "package.json": pkg(), "yarn.lock": "" })).toEqual(["yarn", ["install", "--frozen-lockfile", "--non-interactive"]]);
    expect(cmd({ "package.json": pkg(), "yarn.lock": "", ".yarnrc.yml": "" })).toEqual(["yarn", ["install", "--immutable"]]);
    expect(cmd({ "package.json": pkg({ packageManager: "yarn@4.1.0" }), "yarn.lock": "" })).toEqual(["yarn", ["install", "--immutable"]]);
  });

  it("goes through corepack for a pinned pnpm or yarn version when corepack is available", () => {
    const bins = mkdtempSync(join(tmpdir(), "tt-bins-"));
    fakeBin(bins, "corepack", "exit 0");
    process.env.PATH = bins;
    const dir = project({ "package.json": pkg({ packageManager: "pnpm@9.1.0" }), "pnpm-lock.yaml": "" });
    expect(installCommand(dir, depsStatus(dir)!)).toEqual(["corepack", ["pnpm", "install", "--frozen-lockfile", "--prefer-offline"]]);
    const npm = project({ "package.json": pkg({ packageManager: "npm@10.0.0" }), "package-lock.json": "{}" });
    expect(installCommand(npm, depsStatus(npm)!)[0]).toBe("npm");
  });
});

describe("installDeps", () => {
  it("records the fingerprint on success and serializes installs per worktree", async () => {
    const bins = mkdtempSync(join(tmpdir(), "tt-bins-"));
    const dir = project({ "package.json": pkg(), "package-lock.json": "{}" });
    const log = join(dir, "log.txt");
    fakeBin(bins, "npm", `echo "start $*" >> ${log}; sleep 0.3; mkdir -p node_modules; echo end >> ${log}`);
    process.env.PATH = `${bins}${delimiter}/usr/bin${delimiter}/bin`;
    const status = depsStatus(dir)!;
    const [first, second] = [installDeps(dir, status), installDeps(dir, status)];
    const a = await first.done;
    expect(a).toMatchObject({ ok: true, command: "npm ci --no-audit --no-fund --prefer-offline" });
    const b = await second.done;
    expect(b.ok).toBe(true);
    expect(readFileSync(log, "utf8").split("\n").filter(Boolean)).toEqual(["start ci --no-audit --no-fund --prefer-offline", "end", "start ci --no-audit --no-fund --prefer-offline", "end"]);
    expect(depsStatus(dir)!.changes).toEqual([]);
  });

  it("reports the exit code with the last output lines and leaves no fingerprint on failure", async () => {
    const bins = mkdtempSync(join(tmpdir(), "tt-bins-"));
    const dir = project({ "package.json": pkg(), "pnpm-lock.yaml": "" });
    fakeBin(bins, "pnpm", "echo resolving; echo 'ERR_PNPM_OUTDATED_LOCKFILE lockfile needs updates' >&2; exit 1");
    process.env.PATH = `${bins}${delimiter}/usr/bin${delimiter}/bin`;
    const r = await installDeps(dir, depsStatus(dir)!).done;
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("exited with code 1");
    expect(r.detail).toContain("ERR_PNPM_OUTDATED_LOCKFILE");
    expect(existsSync(join(dir, "node_modules", ".tt-deps.json"))).toBe(false);
  });

  it("names a missing package manager and can be aborted", async () => {
    process.env.PATH = "/nonexistent";
    const dir = project({ "package.json": pkg(), "yarn.lock": "" });
    const missing = await installDeps(dir, depsStatus(dir)!).done;
    expect(missing).toMatchObject({ ok: false, detail: "yarn not found on PATH" });
    const bins = mkdtempSync(join(tmpdir(), "tt-bins-"));
    fakeBin(bins, "yarn", "sleep 5");
    process.env.PATH = `${bins}${delimiter}/usr/bin${delimiter}/bin`;
    const handle = installDeps(dir, depsStatus(dir)!);
    await new Promise((r) => setTimeout(r, 100));
    handle.abort();
    expect(await handle.done).toMatchObject({ ok: false, detail: "was stopped" });
  });
});
