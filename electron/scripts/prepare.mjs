import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(dir, "..");
const fail = (msg) => { console.error(`prepare: ${msg}`); process.exit(1); };

const electronVersion = JSON.parse(readFileSync(join(dir, "node_modules", "electron", "package.json"), "utf8")).version;
const major = Number(electronVersion.split(".")[0]);
if (!(major >= 36)) fail(`Electron ${electronVersion} is too old; node:sqlite needs Electron >= 36`);

const electron = createRequire(import.meta.url)("electron");
const probe = spawnSync(electron, ["-e", "require('node:sqlite')"], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, encoding: "utf8" });
if (probe.status !== 0) fail(`node:sqlite is unavailable in Electron ${electronVersion}:\n${probe.stderr}`);

for (const rel of ["dist/server.js", "dist/mcp.js", "web/dist/index.html"]) {
  if (!existsSync(join(root, rel))) fail(`${rel} missing. Run: npm run build && npm run build:web`);
}

const server = join(dir, "server");
rmSync(server, { recursive: true, force: true });
cpSync(join(root, "dist"), join(server, "dist"), { recursive: true });
cpSync(join(root, "web", "dist"), join(server, "web", "dist"), { recursive: true });
cpSync(join(root, "skills"), join(server, "skills"), { recursive: true });
cpSync(join(root, "package.json"), join(server, "package.json"));
console.log(`prepare: Electron ${electronVersion} has node:sqlite; server copied to electron/server`);
