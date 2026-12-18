// Keep the supervisor independent of node_modules so it can repair a missing tsx.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync, watch, writeFileSync } from "node:fs";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const stamp = "node_modules/.tt-dev-deps";
const loader = "node_modules/tsx/dist/loader.mjs";
const read = path => existsSync(path) ? readFileSync(path, "utf8") : "";

function snapshot() {
  const pkg = JSON.parse(read("package.json"));
  const lock = read("package-lock.json");
  if (lock) JSON.parse(lock); // Wait for a complete file during checkouts.
  const key = createHash("sha256").update(JSON.stringify([
    process.versions.node, process.platform, process.arch, pkg.dependencies, pkg.devDependencies,
    pkg.optionalDependencies, pkg.peerDependencies, pkg.overrides, lock, read(".npmrc"),
  ])).digest("hex");
  const missing = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })
    .filter(name => !existsSync(`node_modules/${name}/package.json`));
  if (!existsSync(loader)) missing.push(loader);
  return { key, missing };
}

function install(manifest) {
  if (lstatSync("node_modules", { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error("Cannot install into shared node_modules. Install in the main checkout.");
  console.log("[dev] Syncing dependencies…");
  // npm considers a partially deleted package installed if its metadata survives.
  if (!existsSync(loader) && existsSync("node_modules/tsx/package.json")) {
    renameSync("node_modules/tsx", `node_modules/.broken-tsx-${Date.now()}`);
  }
  const npm = process.env.npm_execpath;
  const result = spawnSync(npm ? process.execPath : "npm",
    [...(npm ? [npm] : []), "install", "--include=dev", "--no-audit", "--no-fund", "--prefer-offline"],
    { stdio: "inherit" });
  if (result.error || result.status !== 0) throw result.error ?? new Error("npm install failed");
  if (read("package.json") !== manifest) throw new Error("Manifest changed during install, rechecking…");
  const after = snapshot();
  if (after.missing.length) throw new Error("Still missing: " + after.missing.join(", "));
  writeFileSync(stamp, after.key);
}

let server;
let stopping = false;
let revision = 0;
let changed = new Set();
const reasonFile = join(tmpdir(), `tt-dev-restart-${process.pid}`);
const watcher = watch("src", { recursive: true }, (_, file) => {
  if (!file || file.endsWith(".ts")) { revision++; changed.add(file ?? "src"); }
});
// The server records the reason as a project event on its way out; agent sessions keep running detached.
const stop = async (reason) => {
  if (!(server?.exitCode === null && server.signalCode === null)) return;
  writeFileSync(reasonFile, reason);
  server.kill("SIGTERM");
  await once(server, "exit");
};
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {
  stopping = true;
  watcher.close();
  void stop(`dev supervisor received ${signal}`);
});

let previous, attempted, running, lastError;
while (!stopping) {
  try {
    const { key, missing } = snapshot();
    const recorded = read(stamp);
    const state = JSON.stringify([key, missing, revision, recorded]);
    // Wait for two matching samples after a checkout. Only attempt each state once.
    if (previous !== state) {
      previous = state;
      attempted = false;
    } else if (!attempted) {
      attempted = true;
      const shared = lstatSync("node_modules", { throwIfNoEntry: false })?.isSymbolicLink();
      const sync = missing.length > 0 || (!shared && recorded !== key);
      if (sync || running !== revision) {
        const files = [...changed].slice(0, 5).join(", ") + (changed.size > 5 ? ` and ${changed.size - 5} more` : "");
        await stop(sync ? "dev supervisor restarted the server to sync dependencies" : `dev supervisor restarted the server because sources changed (${files})`);
        changed = new Set();
        running = undefined;
        if (stopping) break;
        if (sync) install(read("package.json"));
        server = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
          env: { ...process.env, TT_DEV: "1", TT_RESTART_REASON_FILE: reasonFile }, stdio: "inherit",
        });
        running = revision;
      }
      lastError = undefined;
    }
  } catch (error) {
    if (lastError !== error.message) console.error("[dev]", error.message);
    lastError = error.message;
    if (error instanceof SyntaxError) previous = undefined;
  }
  await sleep(400);
}
