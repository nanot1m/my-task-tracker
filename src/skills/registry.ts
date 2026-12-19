import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { StoreError, type Store } from "../store.js";

export type SkillSource = "preset" | "project";

export interface SkillMeta {
  id: string;
  name: string;
  description: string;
  source: SkillSource;
  category: string | null;
  files: string[];
  enabled?: boolean;
}

export interface Skill extends SkillMeta {
  // SKILL.md without its frontmatter.
  body: string;
  dir: string | null;
}

export const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const presetId = (name: string) => `preset:${name}`;
export const projectSkillId = (id: string) => `project:${id}`;

export const vendorDir = () => process.env.TT_SKILLS_DIR ?? fileURLToPath(new URL("../../skills/vendor/mattpocock/skills", import.meta.url));

const unquote = (v: string) => v.trim().replace(/^(["'])(.*)\1$/, "$2");

export function parseSkillFile(text: string): { name: string | null; description: string | null; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { name: null, description: null, body: text };
  const fields: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (kv) fields[kv[1]!] = unquote(kv[2]!);
  }
  return { name: fields.name ?? null, description: fields.description ?? null, body: text.slice(m[0].length) };
}

export const skillFile = (name: string, description: string, body: string) =>
  `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body.trim()}\n`;

const walk = (dir: string, out: string[] = [], root = dir): string[] => {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out, root);
    else out.push(relative(root, path));
  }
  return out;
};

export function readPreset(dir: string, category: string | null = null): Skill {
  const text = readFileSync(join(dir, "SKILL.md"), "utf8");
  const { name, description, body } = parseSkillFile(text);
  if (!name) throw new StoreError(`${dir}/SKILL.md has no name in its frontmatter`);
  return { id: presetId(name), name, description: description ?? "", source: "preset", category, files: walk(dir).filter((f) => f !== "SKILL.md"), body, dir };
}

export function listPresets(root = vendorDir()): Skill[] {
  if (!existsSync(root)) return [];
  const out: Skill[] = [];
  for (const category of readdirSync(root).sort()) {
    const categoryDir = join(root, category);
    if (!statSync(categoryDir).isDirectory()) continue;
    for (const name of readdirSync(categoryDir).sort()) {
      const dir = join(categoryDir, name);
      if (existsSync(join(dir, "SKILL.md"))) out.push(readPreset(dir, category));
    }
  }
  return out;
}

const meta = ({ body: _body, dir: _dir, ...m }: Skill): SkillMeta => m;

const projectSkills = (store: Store, projectId: string): Skill[] =>
  store.projectSkills(projectId).map((s) => ({ id: projectSkillId(s.id), name: s.name, description: s.description, source: "project", category: null, files: [], body: s.body, dir: null }));

const withEnabled = (skills: Skill[], store: Store, projectId: string | null) => {
  if (!projectId) return skills;
  const enabled = new Set(store.enabledSkills(projectId));
  return skills.map((s) => ({ ...s, enabled: enabled.has(s.id) }));
};

// Presets come first; a project skill named like a preset shadows nothing since ids differ.
export const allSkills = (store: Store, projectId: string | null, root = vendorDir()): Skill[] =>
  withEnabled([...listPresets(root), ...(projectId ? projectSkills(store, projectId) : [])], store, projectId);

export const listSkills = (store: Store, projectId: string | null, root = vendorDir()): SkillMeta[] => allSkills(store, projectId, root).map(meta);

export function getSkill(store: Store, id: string, projectId: string | null, root = vendorDir()): Skill {
  const skill = allSkills(store, projectId, root).find((s) => s.id === id);
  if (!skill) throw new StoreError(`skill ${id} not found`);
  return skill;
}

export const enabledSkillsFor = (store: Store, projectId: string, root = vendorDir()): Skill[] =>
  allSkills(store, projectId, root).filter((s) => s.enabled);
