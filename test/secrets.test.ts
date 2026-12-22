import { describe, expect, it } from "vitest";
import { keychainSecrets, memorySecrets, noSecrets } from "../src/secrets.js";

describe("secrets", () => {
  it("memory store round-trips and deletes", async () => {
    const s = memorySecrets();
    expect(await s.get("k")).toBeNull();
    await s.set("k", "v");
    expect(await s.get("k")).toBe("v");
    await s.delete("k");
    expect(await s.get("k")).toBeNull();
  });

  it("the unavailable store refuses writes with its reason", async () => {
    const s = noSecrets("nope");
    expect(await s.get("k")).toBeNull();
    await expect(s.set("k", "v")).rejects.toThrow("nope");
  });

  it.runIf(process.platform === "darwin" && process.env.TT_TEST_KEYCHAIN === "1")("macOS keychain round-trips through security -i", async () => {
    const s = keychainSecrets();
    const key = `test/${process.pid}`;
    await s.set(key, 'va"lue\\with quotes');
    expect(await s.get(key)).toBe('va"lue\\with quotes');
    await s.delete(key);
    expect(await s.get(key)).toBeNull();
  });
});
