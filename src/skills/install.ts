import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Agent } from "../store.js";
import { skillFile, type Skill } from "./registry.js";

export const SKILLS_DIR: Record<Agent, string> = { claude: ".claude/skills", codex: ".agents/skills" };
const MANIFEST = ".tt-skills.json";
const START = "<!-- tt-skills:start -->";
const END = "<!-- tt-skills:end -->";

export const skillsSection = (agent: Agent, skills: Skill[]): string | null => {
  if (!skills.length) return null;
  const dir = SKILLS_DIR[agent];
  const lines = skills.map((s) => `- ${s.name}: ${s.description || "(no description)"} (${dir}/${s.name}/SKILL.md)`);
  return [
    "# Skills",
    `The project enables these skills. Each is a folder under ${dir} whose SKILL.md holds instructions; read it when the description matches the work at hand. The folders and this section are managed by the task tracker: do not edit or commit them.`,
    ...lines,
  ].join("\n");
};

// Only folders the tracker wrote earlier are removed, so skills committed in the repository survive a toggle.
const writeSkillFolders = (cwd: string, agent: Agent, skills: Skill[]) => {
  const root = join(cwd, SKILLS_DIR[agent]);
  const manifest = join(root, MANIFEST);
  let previous: string[] = [];
  if (existsSync(manifest)) { try { previous = JSON.parse(readFileSync(manifest, "utf8")) as string[]; } catch { previous = []; } }
  for (const name of previous) if (!skills.some((s) => s.name === name)) rmSync(join(root, name), { recursive: true, force: true });
  if (!skills.length) {
    if (existsSync(manifest)) unlinkSync(manifest);
    return;
  }
  mkdirSync(root, { recursive: true });
  for (const s of skills) {
    const dest = join(root, s.name);
    rmSync(dest, { recursive: true, force: true });
    if (s.dir) cpSync(s.dir, dest, { recursive: true });
    else {
      mkdirSync(dest, { recursive: true });
      writeFileSync(join(dest, "SKILL.md"), skillFile(s.name, s.description, s.body));
    }
  }
  writeFileSync(manifest, JSON.stringify(skills.map((s) => s.name)) + "\n");
};

export const mergeAgentsFile = (current: string | null, section: string | null): string | null => {
  const block = section ? `${START}\n${section}\n${END}` : null;
  const stripped = (current ?? "").replace(new RegExp(`\\n?${START}[\\s\\S]*?${END}\\n?`), "\n").replace(/^\n+/, "").replace(/\s*$/, "");
  if (!block) return stripped ? `${stripped}\n` : null;
  return stripped ? `${stripped}\n\n${block}\n` : `${block}\n`;
};

const writeAgentsFile = (cwd: string, section: string | null) => {
  const path = join(cwd, "AGENTS.md");
  const current = existsSync(path) ? readFileSync(path, "utf8") : null;
  const next = mergeAgentsFile(current, section);
  if (next === null) { if (current !== null) unlinkSync(path); }
  else if (next !== current) writeFileSync(path, next);
};

// Claude Code picks skills up from .claude/skills and gets the list in its prompt; Codex reads AGENTS.md.
export function installSkills(cwd: string, agent: Agent, skills: Skill[]): string | null {
  writeSkillFolders(cwd, agent, skills);
  const section = skillsSection(agent, skills);
  if (agent === "codex") { writeAgentsFile(cwd, section); return null; }
  return section;
}
