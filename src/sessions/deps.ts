import { createHash } from "node:crypto";
import { existsSync, globSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { StoreError } from "../store.js";

export type PackageManager = "npm" | "pnpm" | "yarn";

export interface DepsSpec {
  manager: PackageManager;
  // Exact version pinned by package.json#packageManager, if any.
  version: string | null;
  lockfile: string | null;
  // Every manifest and config file whose content affects an install, relative to dir.
  inputs: string[];
}

export interface DepsFingerprint {
  manager: PackageManager;
  version: string | null;
  node: string;
  platform: string;
  files: Record<string, string>;
}

export interface DepsStatus {
  spec: DepsSpec;
  fingerprint: DepsFingerprint;
  installed: DepsFingerprint | null;
  // Human-readable reasons the existing node_modules cannot be reused; empty when compatible.
  changes: string[];
}

const LOCKFILES: Record<string, PackageManager> = {
  "package-lock.json": "npm",
  "npm-shrinkwrap.json": "npm",
  "pnpm-lock.yaml": "pnpm",
  "yarn.lock": "yarn",
};

const RC_FILES = [".npmrc", ".yarnrc", ".yarnrc.yml", ".pnpmfile.cjs", "pnpm-workspace.yaml", ".nvmrc", ".node-version", ".tool-versions"];

export const FINGERPRINT_FILE = join("node_modules", ".tt-deps.json");

const readJson = (file: string): Record<string, unknown> => {
  try { return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>; }
  catch (e) { throw new StoreError(`cannot parse ${file}: ${(e as Error).message}`); }
};

const parsePackageManager = (raw: unknown, file: string): { manager: PackageManager; version: string | null } | null => {
  if (raw === undefined) return null;
  const m = typeof raw === "string" ? /^(npm|pnpm|yarn)(?:@([^+]+))?/.exec(raw) : null;
  if (!m) throw new StoreError(`${file} has an unsupported packageManager ${JSON.stringify(raw)}; expected npm, pnpm or yarn`);
  return { manager: m[1] as PackageManager, version: m[2] ?? null };
};

// pnpm-workspace.yaml is a flat list under `packages:`; a full YAML parser is not needed.
const pnpmWorkspacePatterns = (dir: string): string[] => {
  const file = join(dir, "pnpm-workspace.yaml");
  if (!existsSync(file)) return [];
  const out: string[] = [];
  let inPackages = false;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (/^packages:\s*$/.test(line)) { inPackages = true; continue; }
    if (inPackages && /^\S/.test(line)) inPackages = false;
    const item = inPackages ? /^\s+-\s*["']?([^"'#]+?)["']?\s*(#.*)?$/.exec(line) : null;
    if (item) out.push(item[1]!);
  }
  return out;
};

const workspacePatterns = (pkg: Record<string, unknown>, dir: string): string[] => {
  const ws = pkg.workspaces;
  const fromPkg = Array.isArray(ws) ? ws : ws && typeof ws === "object" && Array.isArray((ws as { packages?: unknown }).packages) ? (ws as { packages: unknown[] }).packages : [];
  return [...fromPkg, ...pnpmWorkspacePatterns(dir)].filter((p): p is string => typeof p === "string");
};

const workspaceManifests = (dir: string, patterns: string[]): string[] => {
  const include = patterns.filter(p => !p.startsWith("!")).map(p => `${p.replace(/\/$/, "")}/package.json`);
  const exclude = patterns.filter(p => p.startsWith("!")).map(p => `${p.slice(1).replace(/\/$/, "")}/package.json`);
  if (!include.length) return [];
  const list = (patterns: string[]) => patterns.length ? globSync(patterns, { cwd: dir }).map(f => f.split(sep).join("/")) : [];
  const excluded = new Set(list(exclude));
  return [...new Set(list(include))].filter(f => !excluded.has(f) && !f.split("/").includes("node_modules")).sort();
};

// Returns null for non-Node projects. Throws when metadata contradicts itself.
export const detectDeps = (dir: string): DepsSpec | null => {
  const manifest = join(dir, "package.json");
  if (!existsSync(manifest)) return null;
  const pkg = readJson(manifest);
  const declared = parsePackageManager(pkg.packageManager, manifest);
  const locks = Object.keys(LOCKFILES).filter(f => existsSync(join(dir, f)));
  const lockManagers = [...new Set(locks.map(f => LOCKFILES[f]!))];
  let manager: PackageManager;
  if (declared) {
    const foreign = locks.filter(f => LOCKFILES[f] !== declared.manager);
    if (foreign.length) throw new StoreError(`${manifest} declares ${declared.manager} but ${foreign.join(", ")} belongs to ${lockManagers.filter(m => m !== declared.manager).join(", ")}; remove the stale lockfile or fix packageManager`);
    manager = declared.manager;
  } else if (lockManagers.length > 1) {
    throw new StoreError(`${dir} has lockfiles for ${lockManagers.join(" and ")} (${locks.join(", ")}); set packageManager in package.json or delete the stale one`);
  } else manager = lockManagers[0] ?? "npm";
  const lockfile = locks[0] ?? null;
  const manifests = workspaceManifests(dir, workspacePatterns(pkg, dir));
  const rc = RC_FILES.filter(f => existsSync(join(dir, f)));
  const inputs = [...new Set(["package.json", ...(lockfile ? [lockfile] : []), ...rc, ...manifests])];
  return { manager, version: declared?.version ?? null, lockfile, inputs };
};

const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 32);

export const depsFingerprint = (dir: string, spec: DepsSpec): DepsFingerprint => ({
  manager: spec.manager,
  version: spec.version,
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  files: Object.fromEntries(spec.inputs.filter(f => existsSync(join(dir, f))).map(f => [f, sha(join(dir, f))])),
});

export const readInstalledFingerprint = (dir: string): DepsFingerprint | null => {
  const file = join(dir, FINGERPRINT_FILE);
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, "utf8")) as DepsFingerprint; } catch { return null; }
};

export const writeInstalledFingerprint = (dir: string, fp: DepsFingerprint) => {
  const file = join(dir, FINGERPRINT_FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(fp, null, 2) + "\n");
};

export const compareFingerprints = (installed: DepsFingerprint | null, current: DepsFingerprint): string[] => {
  if (!installed) return ["no recorded install"];
  const out: string[] = [];
  if (installed.manager !== current.manager) out.push(`package manager changed from ${installed.manager} to ${current.manager}`);
  else if (installed.version !== current.version) out.push(`${current.manager} version changed from ${installed.version ?? "unpinned"} to ${current.version ?? "unpinned"}`);
  if (installed.node !== current.node) out.push(`Node changed from ${installed.node} to ${current.node}`);
  if (installed.platform !== current.platform) out.push(`platform changed from ${installed.platform} to ${current.platform}`);
  const names = [...new Set([...Object.keys(installed.files), ...Object.keys(current.files)])].sort();
  const changed = names.filter(f => installed.files[f] !== current.files[f]);
  if (changed.length) out.push(`changed: ${changed.join(", ")}`);
  return out;
};

const hasModules = (dir: string) => { try { return statSync(join(dir, "node_modules")).isDirectory(); } catch { return false; } };

// Null means a non-Node project where dependency handling should be skipped entirely.
export const depsStatus = (dir: string): DepsStatus | null => {
  const spec = detectDeps(dir);
  if (!spec) return null;
  const fingerprint = depsFingerprint(dir, spec);
  const installed = hasModules(dir) ? readInstalledFingerprint(dir) : null;
  return { spec, fingerprint, installed, changes: compareFingerprints(installed, fingerprint) };
};

// Reuse is only safe when another checkout's install matches our inputs exactly.
export const canReuse = (source: string, target: string): boolean => {
  const status = depsStatus(target);
  if (!status || !hasModules(source)) return false;
  const installed = readInstalledFingerprint(source) ?? (() => { const s = detectDeps(source); return s ? depsFingerprint(source, s) : null; })();
  return !!installed && compareFingerprints(installed, status.fingerprint).length === 0;
};
