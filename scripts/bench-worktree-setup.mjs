#!/usr/bin/env node
// Usage: node scripts/bench-worktree-setup.mjs [repo] [--offline]
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const offline = args.includes("--offline");
const repo = args.find((a) => !a.startsWith("--")) ?? process.cwd();
const scratch = mkdtempSync(join(tmpdir(), "tt-bench-"));
const wt = join(scratch, "wt");
const branch = `bench/${process.pid}`;
const run = (cmd, argv, cwd, env = {}) =>
  execFileSync(cmd, argv, { cwd, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, ...env } });
const rows = [];
const measure = (label, fn) => {
  const start = performance.now();
  fn();
  const seconds = (performance.now() - start) / 1000;
  rows.push([label, seconds]);
  console.error(`${label}: ${seconds.toFixed(1)}s`);
};
const ci = (env) => run("npm", ["ci", "--no-audit", "--no-fund", "--loglevel=error"], wt, env);

try {
  measure("git worktree add", () => run("git", ["worktree", "add", "-q", "-b", branch, wt], repo));
  if (!offline) {
    measure("npm ci, cold npm cache", () => ci({ npm_config_cache: join(scratch, "npm-cache") }));
    rmSync(join(wt, "node_modules"), { recursive: true, force: true });
  }
  measure("npm ci, warm npm cache", () => ci());
  measure("npm ci, node_modules present", () => ci());
  measure("npm install --prefer-offline, nothing to do", () =>
    run("npm", ["install", "--include=dev", "--no-audit", "--no-fund", "--prefer-offline", "--loglevel=error"], wt));
  measure("git worktree remove", () => run("git", ["worktree", "remove", "--force", wt], repo));
} finally {
  if (existsSync(wt)) run("git", ["worktree", "remove", "--force", wt], repo);
  try { run("git", ["branch", "-D", branch], repo); } catch { /* branch was never created */ }
  rmSync(scratch, { recursive: true, force: true });
}

const size = execFileSync("du", ["-sh", join(repo, "node_modules")]).toString().split("\t")[0];
const npmVersion = execFileSync("npm", ["--version"]).toString().trim();
console.log("\n| Step | Seconds |\n|---|---:|");
for (const [label, seconds] of rows) console.log(`| ${label} | ${seconds.toFixed(1)} |`);
console.log(`\nnode ${process.version}, npm ${npmVersion}, ${process.platform} ${process.arch}, node_modules ${size}`);
