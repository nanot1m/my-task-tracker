import { spawn, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..");
const bin = (name) => join(dir, "node_modules", ".bin", name);
const env = { ...process.env, TT_DEV: process.env.TT_DEV ?? "1" };
if (spawnSync(bin("tsc"), ["-p", dir], { stdio: "inherit" }).status !== 0) process.exit(1);
const child = spawn(bin("electron"), [dir, ...process.argv.slice(2)], { stdio: "inherit", env });
child.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
