import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { defaultDbPath, desktopState, serverUrl } from "../src/config.js";

const dir = mkdtempSync(join(tmpdir(), "tt-config-"));
const stateFile = join(dir, "desktop.json");
afterEach(() => { vi.unstubAllEnvs(); rmSync(stateFile, { force: true }); });

it("follows the running desktop app's server and database", () => {
  vi.stubEnv("TT_DESKTOP_STATE", stateFile);
  vi.stubEnv("TT_DB", undefined);
  vi.stubEnv("TT_SERVER_URL", undefined);
  writeFileSync(stateFile, JSON.stringify({ pid: process.pid, port: 51234, db: join(dir, "app.db") }));
  expect(desktopState()).toEqual({ pid: process.pid, port: 51234, db: join(dir, "app.db") });
  expect(serverUrl()).toBe("http://127.0.0.1:51234");
  expect(defaultDbPath()).toBe(join(dir, "app.db"));
});

it("ignores a stale state file and explicit overrides win", () => {
  vi.stubEnv("TT_DESKTOP_STATE", stateFile);
  vi.stubEnv("TT_DB", undefined);
  vi.stubEnv("TT_SERVER_URL", undefined);
  writeFileSync(stateFile, JSON.stringify({ pid: 2 ** 22 - 1, port: 51234, db: join(dir, "app.db") }));
  expect(desktopState()).toBeNull();
  expect(serverUrl()).toBe("http://localhost:4747");
  writeFileSync(stateFile, JSON.stringify({ pid: process.pid, port: 51234, db: join(dir, "app.db") }));
  vi.stubEnv("TT_SERVER_URL", "http://example:1");
  vi.stubEnv("TT_DB", ":memory:");
  expect(serverUrl()).toBe("http://example:1");
  expect(defaultDbPath()).toBe(":memory:");
});

it("tolerates a missing or malformed state file", () => {
  vi.stubEnv("TT_DESKTOP_STATE", join(dir, "nope.json"));
  expect(desktopState()).toBeNull();
  vi.stubEnv("TT_DESKTOP_STATE", stateFile);
  writeFileSync(stateFile, "{not json");
  expect(desktopState()).toBeNull();
});
