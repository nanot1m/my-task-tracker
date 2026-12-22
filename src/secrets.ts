import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { StoreError } from "./store/types.js";
import { resolveTool } from "./tools.js";

const run = promisify(execFile);

export interface SecretStore {
  readonly backend: "keychain" | "secret-tool" | "memory" | "none";
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export const SERVICE = "my-task-tracker";

export const memorySecrets = (): SecretStore => {
  const map = new Map<string, string>();
  return {
    backend: "memory",
    get: async (k) => map.get(k) ?? null,
    set: async (k, v) => { map.set(k, v); },
    delete: async (k) => { map.delete(k); },
  };
};

const fail = (e: unknown) => {
  const err = e as { stderr?: string; code?: unknown };
  return new StoreError(`keychain error: ${(err.stderr ?? "").trim().split("\n").at(-1) || String(err.code ?? "unknown")}`);
};

// Commands go through `security -i` (stdin) so the secret never appears in the process list.
const quote = (s: string) => `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
const security = async (command: string) => {
  const child = execFile("security", ["-i"], { maxBuffer: 1 << 20 });
  let stdout = "", stderr = "";
  child.stdout?.on("data", (d: Buffer) => { stdout += d; });
  child.stderr?.on("data", (d: Buffer) => { stderr += d; });
  child.stdin?.end(`${command}\n`);
  const code = await new Promise<number | null>((ok, no) => { child.on("error", no); child.on("close", ok); });
  return { code, stdout, stderr };
};

export const keychainSecrets = (): SecretStore => ({
  backend: "keychain",
  get: async (key) => {
    try { return (await run("security", ["find-generic-password", "-s", SERVICE, "-a", key, "-w"], { maxBuffer: 1 << 20 })).stdout.replace(/\n$/, ""); }
    catch (e) { if (/could not be found/i.test(String((e as { stderr?: string }).stderr))) return null; throw fail(e); }
  },
  set: async (key, value) => {
    const r = await security(`add-generic-password -U -s ${quote(SERVICE)} -a ${quote(key)} -w ${quote(value)}`);
    if (r.code !== 0 || /error/i.test(r.stderr)) throw fail({ stderr: r.stderr, code: r.code });
  },
  delete: async (key) => {
    try { await run("security", ["delete-generic-password", "-s", SERVICE, "-a", key]); }
    catch (e) { if (!/could not be found/i.test(String((e as { stderr?: string }).stderr))) throw fail(e); }
  },
});

export const secretToolSecrets = (): SecretStore => ({
  backend: "secret-tool",
  get: async (key) => {
    try { return (await run("secret-tool", ["lookup", "service", SERVICE, "account", key])).stdout || null; }
    catch (e) { if ((e as { code?: unknown }).code === 1) return null; throw fail(e); }
  },
  set: (key, value) => new Promise<void>((ok, no) => {
    const child = execFile("secret-tool", ["store", `--label=${SERVICE} ${key}`, "service", SERVICE, "account", key], (e) => (e ? no(fail(e)) : ok()));
    child.stdin?.end(value);
  }),
  delete: async (key) => { try { await run("secret-tool", ["clear", "service", SERVICE, "account", key]); } catch (e) { if ((e as { code?: unknown }).code !== 1) throw fail(e); } },
});

export const noSecrets = (reason: string): SecretStore => ({
  backend: "none",
  get: async () => null,
  set: async () => { throw new StoreError(reason); },
  delete: async () => {},
});

export const defaultSecrets = (): SecretStore => {
  if (process.platform === "darwin") return keychainSecrets();
  if (resolveTool("secret-tool")) return secretToolSecrets();
  return noSecrets("no OS keychain available: install libsecret's secret-tool to store credentials");
};
