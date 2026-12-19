#!/usr/bin/env node
// Usage: node scripts/update-vendored-skills.mjs [ref] [--from <checkout>]
// Refreshes skills/vendor/mattpocock from github.com/mattpocock/skills at ref (default: main).
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "https://github.com/mattpocock/skills";
const root = fileURLToPath(new URL("..", import.meta.url));
const target = join(root, "skills", "vendor", "mattpocock");

const args = process.argv.slice(2);
const fromIndex = args.indexOf("--from");
const from = fromIndex === -1 ? null : args[fromIndex + 1];
const ref = args.filter((a, i) => a !== "--from" && i !== fromIndex + 1)[0] ?? "main";

const git = (cwd, ...a) => execFileSync("git", a, { cwd, stdio: "pipe" }).toString().trim();

let checkout = from;
let scratch = null;
if (!checkout) {
  scratch = mkdtempSync(join(tmpdir(), "mattpocock-skills-"));
  checkout = scratch;
  git(checkout, "init", "-q");
  git(checkout, "remote", "add", "origin", REPO);
  git(checkout, "fetch", "-q", "--depth", "1", "origin", ref);
  git(checkout, "checkout", "-q", "FETCH_HEAD");
}
const commit = git(checkout, "rev-parse", "HEAD");
const version = JSON.parse(readFileSync(join(checkout, "package.json"), "utf8")).version ?? null;

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
cpSync(join(checkout, "LICENSE"), join(target, "LICENSE"));
cpSync(join(checkout, "skills"), join(target, "skills"), { recursive: true });
const source = { repository: REPO, ref, commit, version, fetched_at: new Date().toISOString() };
writeFileSync(join(target, "SOURCE.json"), JSON.stringify(source, null, 2) + "\n");
if (scratch) rmSync(scratch, { recursive: true, force: true });
console.log(`vendored ${REPO}@${commit.slice(0, 7)} (v${version}) into ${target}`);
