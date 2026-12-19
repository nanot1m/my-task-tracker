import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { installSkills, mergeAgentsFile, skillsSection } from "../src/skills/install.js";
import { allSkills, enabledSkillsFor, getSkill, listPresets, listSkills, parseSkillFile, presetId, projectSkillId, vendorDir, type Skill } from "../src/skills/registry.js";
import { SessionManager } from "../src/sessions/index.js";
import { Store } from "../src/store.js";

vi.setConfig({ testTimeout: 30_000 });

const vendor = join(vendorDir(), "..");
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "tt-skills-")));
const custom = (name: string, body = "# Custom\n\nDo the thing."): Skill =>
  ({ id: projectSkillId(name), name, description: `use ${name}`, source: "project", category: null, files: [], body, dir: null });

describe("vendored presets", () => {
  it("pins a commit of mattpocock/skills with its license", () => {
    const source = JSON.parse(readFileSync(join(vendor, "SOURCE.json"), "utf8"));
    expect(source.repository).toBe("https://github.com/mattpocock/skills");
    expect(source.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(readFileSync(join(vendor, "LICENSE"), "utf8")).toMatch(/MIT License[\s\S]*Matt Pocock/);
  });

  it("lists every vendored SKILL.md with a unique name matching its folder", () => {
    const presets = listPresets();
    expect(presets.length).toBeGreaterThanOrEqual(30);
    const names = presets.map((p) => p.name);
    expect(new Set(names).size).toBe(names.length);
    for (const p of presets) {
      expect(p.dir!.endsWith(`/${p.category}/${p.name}`)).toBe(true);
      expect(p.description.trim()).not.toBe("");
      expect(p.body).not.toMatch(/^---/);
      for (const f of p.files) expect(existsSync(join(p.dir!, f))).toBe(true);
    }
    const dirs = readdirSync(vendorDir()).flatMap((c) => readdirSync(join(vendorDir(), c)).filter((n) => existsSync(join(vendorDir(), c, n, "SKILL.md"))));
    expect(names.length).toBe(dirs.length);
    expect(presets.find((p) => p.name === "tdd")).toMatchObject({ id: "preset:tdd", category: "engineering", source: "preset" });
    expect(presets.find((p) => p.name === "tdd")!.files).toEqual(expect.arrayContaining(["mocking.md", "tests.md", "agents/openai.yaml"]));
  });

  it("parses frontmatter with quoted values and nested keys", () => {
    const parsed = parseSkillFile('---\nname: pr\ndescription: "Use when: writing."\nmetadata:\n  credits:\n    skill: x\n---\n\n# PR\nbody');
    expect(parsed).toEqual({ name: "pr", description: "Use when: writing.", body: "\n# PR\nbody" });
    expect(parseSkillFile("no frontmatter")).toEqual({ name: null, description: null, body: "no frontmatter" });
  });
});

describe("skill store", () => {
  it("creates, edits, enables and deletes project skills", () => {
    const store = new Store(":memory:");
    const p = store.addProject("demo", "/tmp/demo");
    expect(() => store.createSkill(p.id, { name: "Bad Name", body: "x" })).toThrow(/lowercase/);
    expect(() => store.createSkill(p.id, { name: "ok", body: " " })).toThrow(/body is required/);
    const s = store.createSkill(p.id, { name: "house-style", description: "Our conventions", body: "# Style\nUse tabs." });
    expect(() => store.createSkill(p.id, { name: "house-style", body: "dup" })).toThrow(/already exists/);
    store.setSkillEnabled(p.id, presetId("tdd"), true);
    store.setSkillEnabled(p.id, projectSkillId(s.id), true);
    expect(store.enabledSkills(p.id)).toEqual([presetId("tdd"), projectSkillId(s.id)]);
    const listed = listSkills(store, p.id);
    expect(listed.filter((x) => x.enabled).map((x) => x.name)).toEqual(["tdd", "house-style"]);
    expect(listed.find((x) => x.id === projectSkillId(s.id))).toMatchObject({ source: "project", category: null, files: [], description: "Our conventions" });
    expect(getSkill(store, projectSkillId(s.id), p.id).body).toBe("# Style\nUse tabs.");
    expect(() => getSkill(store, "preset:nope", p.id)).toThrow(/not found/);
    store.updateSkill(s.id, { body: "# Style\nUse spaces." });
    expect(store.getProjectSkill(s.id)).toMatchObject({ name: "house-style", description: "Our conventions", body: "# Style\nUse spaces." });
    store.setSkillEnabled(p.id, presetId("tdd"), false);
    store.deleteSkill(s.id);
    expect(store.enabledSkills(p.id)).toEqual([]);
    expect(listSkills(store, p.id).some((x) => x.source === "project")).toBe(false);
    expect(listSkills(store, null).every((x) => x.enabled === undefined && x.source === "preset")).toBe(true);
  });
});

describe("installing skills into a worktree", () => {
  it("writes Claude Code skill folders and returns a prompt section", () => {
    const cwd = tmp();
    const tdd = listPresets().find((p) => p.name === "tdd")!;
    const section = installSkills(cwd, "claude", [tdd, custom("house-style")]);
    expect(section).toContain("# Skills");
    expect(section).toContain(`- tdd: ${tdd.description} (.claude/skills/tdd/SKILL.md)`);
    expect(section).toContain("- house-style: use house-style (.claude/skills/house-style/SKILL.md)");
    expect(section).toContain("do not edit or commit them");
    expect(readFileSync(join(cwd, ".claude/skills/tdd/SKILL.md"), "utf8")).toBe(readFileSync(join(tdd.dir!, "SKILL.md"), "utf8"));
    expect(existsSync(join(cwd, ".claude/skills/tdd/mocking.md"))).toBe(true);
    expect(readFileSync(join(cwd, ".claude/skills/house-style/SKILL.md"), "utf8")).toBe('---\nname: house-style\ndescription: "use house-style"\n---\n\n# Custom\n\nDo the thing.\n');
    expect(existsSync(join(cwd, "AGENTS.md"))).toBe(false);
    rmSync(cwd, { recursive: true, force: true });
  });

  it("removes only folders it installed when a skill is disabled", () => {
    const cwd = tmp();
    mkdirSync(join(cwd, ".claude/skills/committed"), { recursive: true });
    writeFileSync(join(cwd, ".claude/skills/committed/SKILL.md"), "ours");
    installSkills(cwd, "claude", [custom("a"), custom("b")]);
    expect(installSkills(cwd, "claude", [custom("b", "# v2")])).toContain("- b:");
    expect(existsSync(join(cwd, ".claude/skills/a"))).toBe(false);
    expect(readFileSync(join(cwd, ".claude/skills/b/SKILL.md"), "utf8")).toContain("# v2");
    expect(installSkills(cwd, "claude", [])).toBeNull();
    expect(readdirSync(join(cwd, ".claude/skills"))).toEqual(["committed"]);
    rmSync(cwd, { recursive: true, force: true });
  });

  it("manages an AGENTS.md section for Codex without touching the rest of the file", () => {
    const cwd = tmp();
    writeFileSync(join(cwd, "AGENTS.md"), "# Repo rules\n\nRun the tests.\n");
    expect(installSkills(cwd, "codex", [custom("house-style")])).toBeNull();
    const once = readFileSync(join(cwd, "AGENTS.md"), "utf8");
    expect(once).toBe(`# Repo rules\n\nRun the tests.\n\n<!-- tt-skills:start -->\n${skillsSection("codex", [custom("house-style")])}\n<!-- tt-skills:end -->\n`);
    expect(once).toContain(".agents/skills/house-style/SKILL.md");
    expect(existsSync(join(cwd, ".agents/skills/house-style/SKILL.md"))).toBe(true);
    installSkills(cwd, "codex", [custom("house-style")]);
    expect(readFileSync(join(cwd, "AGENTS.md"), "utf8")).toBe(once);
    installSkills(cwd, "codex", [custom("other")]);
    const swapped = readFileSync(join(cwd, "AGENTS.md"), "utf8");
    expect(swapped).toContain("- other:");
    expect(swapped).not.toContain("house-style");
    expect(swapped.match(/tt-skills:start/g)).toHaveLength(1);
    installSkills(cwd, "codex", []);
    expect(readFileSync(join(cwd, "AGENTS.md"), "utf8")).toBe("# Repo rules\n\nRun the tests.\n");
    rmSync(join(cwd, "AGENTS.md"));
    installSkills(cwd, "codex", [custom("x")]);
    expect(readFileSync(join(cwd, "AGENTS.md"), "utf8")).toMatch(/^<!-- tt-skills:start -->\n# Skills/);
    installSkills(cwd, "codex", []);
    expect(existsSync(join(cwd, "AGENTS.md"))).toBe(false);
    expect(mergeAgentsFile(null, null)).toBeNull();
    rmSync(cwd, { recursive: true, force: true });
  });

  it("installs the project's enabled skills before launching an agent and lists them in the prompt", async () => {
    const dir = tmp();
    const env = { ...process.env, GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "a@x", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "a@x" };
    const repo = join(dir, "repo");
    mkdirSync(repo);
    execFileSync("git", ["init", "-q", "-b", "master"], { cwd: repo, env });
    writeFileSync(join(repo, "a.txt"), "1");
    execFileSync("git", ["add", "."], { cwd: repo, env });
    execFileSync("git", ["commit", "-q", "-m", "first"], { cwd: repo, env });
    const argsFile = join(dir, "args.txt");
    const bin = join(dir, "claude");
    writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > ${argsFile}\n`);
    chmodSync(bin, 0o755);
    const store = new Store(join(dir, "t.db"));
    const project = store.addProject("demo", repo);
    const house = store.createSkill(project.id, { name: "house-style", description: "Our conventions", body: "# Style" });
    store.setSkillEnabled(project.id, presetId("tdd"), true);
    store.setSkillEnabled(project.id, projectSkillId(house.id), true);
    expect(enabledSkillsFor(store, project.id).map((s) => s.name)).toEqual(["tdd", "house-style"]);
    const mgr = new SessionManager(store, { worktreeDir: join(dir, "wt"), fallbackCwd: dir, dbPath: join(dir, "t.db"), maxSessions: 1, maxPerGoal: 1, claudeBin: bin, extraArgs: [], codexBin: bin, codexArgs: [] }, () => {});
    const task = store.create("human:a", { title: "t", project: project.id });
    mgr.run("human:a", task.id);
    const end = Date.now() + 5000;
    while (!existsSync(argsFile) && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
    const prompt = readFileSync(argsFile, "utf8");
    const session = store.sessionsForTask(task.id)[0]!;
    expect(prompt).toContain("# Skills");
    expect(prompt).toContain("- tdd:");
    expect(prompt).toContain("- house-style: Our conventions (.claude/skills/house-style/SKILL.md)");
    expect(existsSync(join(session.cwd, ".claude/skills/tdd/SKILL.md"))).toBe(true);
    expect(existsSync(join(session.cwd, ".claude/skills/house-style/SKILL.md"))).toBe(true);
    expect(allSkills(store, project.id).filter((s) => s.enabled)).toHaveLength(2);
    mgr.stopAll();
    const quiet = Date.now() + 5000;
    while (store.activeSessions().length && Date.now() < quiet) await new Promise((r) => setTimeout(r, 25));
    rmSync(dir, { recursive: true, force: true });
  });
});
