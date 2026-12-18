import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..");
const bin = (name) => join(dir, "node_modules", ".bin", name);
const scratch = mkdtempSync(join(tmpdir(), "tt-desktop-smoke-"));
const { TT_SERVER_URL: _ignored, ...env } = process.env;
try {
  if (spawnSync(bin("tsc"), ["-p", dir], { stdio: "inherit" }).status !== 0) process.exit(1);
  const result = spawnSync(bin("electron"), [dir, `--user-data-dir=${scratch}`], {
    stdio: "inherit", timeout: 90_000,
    env: { ...env, TT_SMOKE: "1", TT_DEV: "", TT_DB: join(scratch, "tasks.db"), TT_DESKTOP_STATE: join(scratch, "desktop.json") },
  });
  process.exit(result.status ?? 1);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
