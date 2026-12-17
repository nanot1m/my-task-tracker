import { expect, it, vi } from "vitest";
import { codexBinary, listCodexModels } from "../src/codex.js";

it("honors an explicit CLI override", () => {
  vi.stubEnv("TT_CODEX_BIN", "/custom/codex");
  try { expect(codexBinary()).toBe("/custom/codex"); }
  finally { vi.unstubAllEnvs(); }
});

it("keeps manual selection available when discovery fails", async () => {
  expect(await listCodexModels("/missing/codex")).toEqual([]);
});
