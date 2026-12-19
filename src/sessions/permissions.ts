import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { dataDir, sessionsDir } from "../config.js";

export interface PermissionScope { worktreeDir: string; cwd: string; repo: string | null }

const DELETE_PREFIXES = ["rm -rf", "rm -fr", "rm -r", "rm -f", "rm", "mv", "git worktree remove --force", "git worktree remove -f", "git worktree remove"];
const BRANCH_PREFIXES = ["worktree prune", "branch -D task/", "branch -d task/"];

const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };

// Agents type both forms, and Claude Code matches Bash rules on the literal command text.
const spellings = (p: string) => {
  const home = homedir();
  return [...new Set([p, real(p), p.startsWith(home + "/") ? "~" + p.slice(home.length) : p])];
};

export const trackerRoots = (o: PermissionScope) =>
  [...new Set([o.worktreeDir, o.cwd, join(dataDir(), "orphans"), join(dataDir(), "patches"), sessionsDir()].flatMap(spellings))];

export const permissionRules = (o: PermissionScope): string[] => {
  const rules: string[] = [];
  for (const root of trackerRoots(o)) {
    for (const cmd of DELETE_PREFIXES) rules.push(`Bash(${cmd} ${root}/:*)`);
  }
  const repos = o.repo ? spellings(o.repo) : [];
  for (const cmd of BRANCH_PREFIXES) {
    rules.push(`Bash(git ${cmd}:*)`);
    for (const repo of repos) rules.push(`Bash(git -C ${repo} ${cmd}:*)`);
  }
  return rules;
};

export const sessionSettingsPath = (id: string) => join(sessionsDir(), `${id}.settings.json`);

export const writeSessionSettings = (id: string, scope: PermissionScope): string => {
  const path = sessionSettingsPath(id);
  if (!existsSync(sessionsDir())) mkdirSync(sessionsDir(), { recursive: true });
  writeFileSync(path, JSON.stringify({ permissions: { allow: permissionRules(scope) } }, null, 2) + "\n");
  return path;
};
