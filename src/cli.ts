#!/usr/bin/env node
import { Command } from "commander";
import { basename } from "node:path";
import { gitInit, inspectPath } from "./folders.js";
import { cloneRepo, defaultDestinationDir, parseRepo } from "./github.js";
import { Store, StoreError, STATUSES, LIMIT_RANGE, type Limits, type Status, type Task } from "./store.js";
import { dataDir, defaultActor, defaultDbPath, serverUrl } from "./config.js";
import { deleteTask } from "./delete.js";
import { fmtSize, planSweep, runSweep } from "./sessions/cleanup.js";
import { createInterface } from "node:readline/promises";
import { join } from "node:path";
import { describeHook, HOOK_ACTIONS, HOOK_TRIGGERS, validateHooks, type TaskHook } from "./hooks.js";
import { importFromGitHub, type IssueState } from "./issues.js";
import { importFromJira, jiraSession, type StatusCategory } from "./jira-import.js";
import { JiraConnector } from "./jira/connector.js";
import { defaultSecrets } from "./secrets.js";

const program = new Command()
  .name("tt")
  .description("Task tracker for humans and agents")
  .option("--db <path>", "sqlite file", defaultDbPath())
  .option("--as <actor>", "actor id, e.g. human:alice or agent:session-123", defaultActor())
  .option("--json", "machine-readable output");

type Opts = { db: string; as: string; json?: boolean };

const withStore = (fn: (store: Store, actor: string, opts: Opts) => void) => () => {
  const opts = program.opts<Opts>();
  const store = new Store(opts.db);
  try {
    fn(store, opts.as, opts);
  } catch (e) {
    if (e instanceof StoreError) {
      console.error(`error: ${e.message}`);
      process.exitCode = 1;
    } else throw e;
  } finally {
    store.close();
  }
};

const fmt = (t: Task) =>
  `${t.id}  ${t.status.padEnd(11)} ${(t.assignee ?? "-").padEnd(22)} ${"  ".repeat(t.depth)}${t.title}` +
  (t.last_update ? `\n${" ".repeat(42)}${"  ".repeat(t.depth)}↳ ${t.last_update}` : "");

const parseHooks = (raw: string[]): TaskHook[] => validateHooks(raw.flatMap((j) => {
  let v: unknown;
  try { v = JSON.parse(j); } catch { throw new StoreError(`--hook expects JSON like {"on":"done","action":"move_task","target":"<id>"}`); }
  return Array.isArray(v) ? v : [v];
}));
const fmtHooks = (t: Task) => t.hooks.map((h) => `  on ${h.on}: ${describeHook(h)}`).join("\n") || "  none";

const out = (opts: Opts, data: unknown, text: () => string) =>
  console.log(opts.json ? JSON.stringify(data, null, 2) : text());

const project = program.command("project").description("manage projects");
project.command("add <path> [name]").description("register a repository as a project (name defaults to the folder name)")
  .option("--init", "run git init when the folder is not a repository yet")
  .action(async (first: string, second: string | undefined, o: { init?: boolean }) => {
    const opts = program.opts<Opts>();
    const store = new Store(opts.db);
    try {
      // The original order was `add <name> <path>`; keep it working when only the second argument looks like a path.
      const [path, name] = second && !first.includes("/") && second.includes("/") ? [second, first] : [first, second];
      const info = o.init ? await gitInit(path, store.projects()) : await inspectPath(path, store.projects());
      if (info.error) throw new StoreError(info.error);
      const p = store.addProject(name ?? basename(info.path), info.path);
      out(opts, { ...p, branch: info.branch, remote: info.remote }, () => `${p.id}  ${p.name}  ${p.path}\nbranch: ${info.branch ?? "-"}  remote: ${info.remote ?? "-"}`);
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      console.error(`error: ${e.message}`);
      process.exitCode = 1;
    } finally {
      store.close();
    }
  });
project.command("import <repo>").description("clone a GitHub repository with gh and register it as a project (URL or owner/name)")
  .option("--dir <path>", "parent folder to clone into (default: the parent of the last project, else ~/dev)")
  .option("--name <name>", "project name (default: the repository name)")
  .option("--install", "install dependencies after cloning")
  .action(async (repo: string, o: { dir?: string; name?: string; install?: boolean }) => {
    const opts = program.opts<Opts>();
    const store = new Store(opts.db);
    try {
      const name = o.name ?? parseRepo(repo).name;
      if (store.findProject(name)) throw new StoreError(`project ${name} already exists`);
      const r = await cloneRepo(repo, { dir: o.dir ?? defaultDestinationDir(store.projects()), install: o.install, projects: store.projects(), onEvent: (e) => {
        if (opts.json) return;
        if (e.type === "status") console.error(e.message);
        else if (e.type === "output") console.error(`  ${e.line}`);
        else if (e.type === "install") console.error(e.result.ok ? `dependencies installed with ${e.result.command} in ${e.result.seconds}s` : `dependency install failed: ${e.result.detail}`);
      } });
      const p = store.addProject(name, r.path);
      out(opts, { ...p, ...r }, () => `${p.id}  ${p.name}  ${p.path}\nbranch: ${r.branch ?? "-"}  remote: ${r.remote ?? "-"}  package manager: ${r.manager ?? "-"}`);
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      const fix = (e as { fix?: string | null }).fix;
      console.error(`error: ${e.message}${fix ? `\nfix: ${fix}` : ""}`);
      process.exitCode = 1;
    } finally {
      store.close();
    }
  });
project.command("list").description("list projects")
  .action(() =>
    withStore((s, _actor, opts) => { const ps = s.projects(); out(opts, ps, () => ps.map((p) => `${p.id}  ${p.name.padEnd(20)} ${p.path}`).join("\n") || "no projects"); })());

project.command("cleanup <name>").description("remove worktrees and task branches left behind by finished tasks")
  .option("-y, --yes", "skip the confirmation prompt")
  .option("--dry-run", "only show what would be removed")
  .action(async (name: string, o: { yes?: boolean; dryRun?: boolean }) => {
    const opts = program.opts<Opts>();
    const store = new Store(opts.db);
    try {
      const p = store.resolveProject(name);
      const items = planSweep(store, p);
      if (!items.length) { out(opts, items, () => "nothing to clean up"); return; }
      const line = (i: (typeof items)[number]) => `${i.kind.padEnd(9)} ${i.name}${i.size !== null ? ` (${fmtSize(i.size)})` : ""}  · ${i.reason}`;
      if (o.dryRun) { out(opts, items, () => items.map(line).join("\n")); return; }
      if (!opts.json) console.log(items.map(line).join("\n"));
      if (!o.yes) {
        const rl = createInterface({ input: process.stdin, output: process.stderr });
        const answer = (await rl.question(`Remove ${items.length} item${items.length === 1 ? "" : "s"}? [y/N] `)).trim().toLowerCase();
        rl.close();
        if (answer !== "y" && answer !== "yes") { console.error("aborted"); return; }
      }
      const r = runSweep(store, p, { patchDir: join(dataDir(), "patches") }, opts.as);
      out(opts, r, () => [r.summary, ...r.removed.map((x) => `removed ${x}`), ...r.patches.map((x) => `saved ${x}`), ...r.errors.map((x) => `failed: ${x}`)].join("\n"));
      if (r.errors.length) process.exitCode = 1;
    } catch (e) {
      if (e instanceof StoreError) { console.error(`error: ${e.message}`); process.exitCode = 1; } else throw e;
    } finally {
      store.close();
    }
  });
const DEFAULT_LIMITS = { max_sessions: Number(process.env.TT_MAX_SESSIONS ?? 3), max_per_goal: Number(process.env.TT_MAX_PER_GOAL ?? 2), max_resolvers: Number(process.env.TT_MAX_RESOLVERS ?? 1) };
const fmtLimits = (l: Limits) => `max parallel agents: ${l.max_sessions}\nmax parallel agents per parent task: ${l.max_per_goal}\nmax parallel conflict resolvers: ${l.max_resolvers}`;
const settings = program.command("settings").description("show scheduler settings");
settings.action(() => withStore((s, _actor, opts) => { const l = s.limits(DEFAULT_LIMITS); out(opts, l, () => fmtLimits(l)); })());
settings.command("set").description(`change scheduler settings (${LIMIT_RANGE.min}..${LIMIT_RANGE.max}); the running server applies them without a restart`)
  .option("--max-sessions <n>", "max parallel agents")
  .option("--max-per-goal <n>", "max parallel agents per parent task")
  .option("--max-resolvers <n>", "max parallel conflict resolvers (their own pool, not counted against the caps above)")
  .action((o: { maxSessions?: string; maxPerGoal?: string; maxResolvers?: string }) =>
    withStore((s, _actor, opts) => {
      if (o.maxSessions === undefined && o.maxPerGoal === undefined && o.maxResolvers === undefined) throw new StoreError("pass --max-sessions, --max-per-goal and/or --max-resolvers");
      const l = s.setLimits({ max_sessions: o.maxSessions, max_per_goal: o.maxPerGoal, max_resolvers: o.maxResolvers }, DEFAULT_LIMITS);
      out(opts, l, () => fmtLimits(l));
    })());

program.command("create <title>")
  .description("create a task")
  .option("-d, --description <text>")
  .option("-P, --project <name>")
  .option("-p, --parent <id>")
  .option("-a, --assignee <actor>")
  .option("--ready", "start in todo, ready for pickup, instead of backlog")
  .option("--auto-merge", "merge the PR automatically once checks pass (default: the project toggle)")
  .option("--no-auto-merge", "never merge the PR automatically")
  .option("--hook <json>", `action to run on completion, repeatable: {"on":"done","action":"move_task","target":"<id>"}`, (v: string, all: string[]) => [...all, v], [] as string[])
  .action((title: string, o: { description?: string; project?: string; parent?: string; assignee?: string; ready?: boolean; autoMerge?: boolean; hook: string[] }) =>
    withStore((s, actor, opts) => {
      const t = s.create(actor, { title, description: o.description, project: o.project, parent_id: o.parent, assignee: o.assignee, status: o.ready ? "todo" : "backlog", auto_merge: o.autoMerge, hooks: o.hook.length ? parseHooks(o.hook) : undefined });
      out(opts, t, () => fmt(t));
    })());

const importCmd = program.command("import").description("import work from outside the tracker");
importCmd.command("issues").description("create tasks from the project's GitHub issues via gh; pass --ids or at least one filter")
  .option("-P, --project <name>", "project (required when more than one exists)")
  .option("--ids <numbers>", "comma-separated issue numbers")
  .option("--filter <text>", "text matched against number, title and body")
  .option("--label <name>", "require a label, repeatable", (v: string, all: string[]) => [...all, v], [] as string[])
  .option("--assignee <login>")
  .option("--milestone <title>")
  .option("--state <state>", "open, closed or all", "open")
  .option("--ready", "start in todo instead of backlog")
  .option("--comment", "comment on the issue with the PR link when the task is done")
  .action(async (o: { project?: string; ids?: string; filter?: string; label: string[]; assignee?: string; milestone?: string; state: string; ready?: boolean; comment?: boolean }) => {
    const opts = program.opts<Opts>();
    const store = new Store(opts.db);
    try {
      const all = store.projects();
      const project = o.project ? store.resolveProject(o.project) : all.length === 1 ? all[0]! : null;
      if (!project) throw new StoreError(`--project is required; known: ${all.map((p) => p.name).join(", ")}`);
      if (!["open", "closed", "all"].includes(o.state)) throw new StoreError("--state must be open, closed or all");
      const ids = o.ids?.split(",").map((n) => Number(n.trim())).filter(Boolean);
      const r = await importFromGitHub(store, opts.as, project, { ids, text: o.filter, labels: o.label, assignee: o.assignee, milestone: o.milestone, state: o.state as IssueState, status: o.ready ? "todo" : "backlog", comment: o.comment });
      out(opts, r, () => [...r.created.map(fmt), ...r.skipped.map((x) => `skipped ${r.repo}#${x.number}: already imported as ${x.task_id}`)].join("\n") || "nothing to import");
    } catch (e) {
      if (e instanceof StoreError) { console.error(`error: ${e.message}`); process.exitCode = 1; } else throw e;
    } finally { store.close(); }
  });

importCmd.command("jira").description("create tasks from Jira issues; pass --key, --jql or at least one filter; the project must be connected to Jira in the board")
  .option("-P, --project <name>", "tracker project (required when more than one exists)")
  .option("--key <key>", "issue key, repeatable", (v: string, all: string[]) => [...all, v], [] as string[])
  .option("--jql <query>", "free-form JQL, ANDed with the filters")
  .option("--jira-project <key>", "Jira project key or name")
  .option("--type <name>", "issue type")
  .option("--status-category <category>", "new, indeterminate or done")
  .option("--assignee <who>", "account id, name, me or none")
  .option("--sprint <name>", "sprint name, or open, future or none")
  .option("--label <name>", "require a label, repeatable", (v: string, all: string[]) => [...all, v], [] as string[])
  .option("--text <text>", "full-text search")
  .option("--ready", "start in todo instead of backlog")
  .option("--comment", "comment on the issue with the PR link when the task is done")
  .option("--transition <status>", "with --comment: move the issue to this status when the task is done")
  .action(async (o: { project?: string; key: string[]; jql?: string; jiraProject?: string; type?: string; statusCategory?: string; assignee?: string; sprint?: string; label: string[]; text?: string; ready?: boolean; comment?: boolean; transition?: string }) => {
    const opts = program.opts<Opts>();
    const store = new Store(opts.db);
    try {
      const all = store.projects();
      const project = o.project ? store.resolveProject(o.project) : all.length === 1 ? all[0]! : null;
      if (!project) throw new StoreError(`--project is required; known: ${all.map((p) => p.name).join(", ")}`);
      if (o.statusCategory && !["new", "indeterminate", "done"].includes(o.statusCategory)) throw new StoreError("--status-category must be new, indeterminate or done");
      const r = await importFromJira(store, opts.as, project, { keys: o.key, jql: o.jql, project: o.jiraProject, type: o.type, status_category: o.statusCategory as StatusCategory | undefined, assignee: o.assignee, sprint: o.sprint, labels: o.label, text: o.text, status: o.ready ? "todo" : "backlog", comment: o.comment, transition: o.transition }, () => jiraSession(new JiraConnector({ secrets: defaultSecrets(), store }), project));
      out(opts, r, () => [...r.created.map(fmt), ...r.skipped.map((x) => `skipped ${x.key}: already imported as ${x.task_id}`)].join("\n") || "nothing to import");
    } catch (e) {
      if (e instanceof StoreError) { console.error(`error: ${e.message}`); process.exitCode = 1; } else throw e;
    } finally { store.close(); }
  });

program.command("list")
  .description("list tasks")
  .option("-s, --status <status>", `one of ${STATUSES.join(", ")}`)
  .option("-a, --assignee <actor>")
  .option("-P, --project <name>")
  .option("--mine", "tasks assigned to the current actor")
  .action((o: { status?: Status; assignee?: string; project?: string; mine?: boolean }) =>
    withStore((s, actor, opts) => {
      const tasks = s.list({ status: o.status, assignee: o.mine ? actor : o.assignee, project_id: o.project ? s.resolveProject(o.project).id : undefined });
      out(opts, tasks, () => tasks.map(fmt).join("\n") || "no tasks");
    })());

program.command("tree [id]")
  .description("show tasks as a tree")
  .action((id?: string) =>
    withStore((s, _actor, opts) => {
      const tree = s.tree(id);
      const flat: Task[] = [];
      const walk = (nodes: (Task & { children: Task[] })[]) =>
        nodes.forEach((n) => { flat.push(n); walk(n.children as (Task & { children: Task[] })[]); });
      walk(tree);
      out(opts, tree, () => flat.map(fmt).join("\n") || "no tasks");
    })());

program.command("show <id>")
  .description("show a task with its event log")
  .action((id: string) =>
    withStore((s, _actor, opts) => {
      const t = s.get(id);
      const events = s.events(id);
      out(opts, { ...t, events }, () =>
        [fmt(t), `auto-merge: ${s.autoMerge(t) ? "on" : "off"}${t.auto_merge === null ? " (project default)" : ""}`, t.hooks.length && `hooks:\n${fmtHooks(t)}`, t.description && `\n${t.description}\n`, ...events.map((e) => `  ${e.created_at}  ${e.actor}  ${e.kind}  ${e.body}`)]
          .filter(Boolean).join("\n"));
    })());

program.command("claim <id>").description("take a task and mark it in progress")
  .action((id: string) => withStore((s, actor, opts) => { const t = s.claim(actor, id); out(opts, t, () => fmt(t)); })());

program.command("release <id>").description("give a task back")
  .action((id: string) => withStore((s, actor, opts) => { const t = s.release(actor, id); out(opts, t, () => fmt(t)); })());

program.command("unassign <id>").description("clear the assignee")
  .action((id: string) => withStore((s, actor, opts) => { const t = s.unassign(actor, id); out(opts, t, () => fmt(t)); })());

program.command("update <id> <message>").description("post a progress update")
  .action((id: string, message: string) =>
    withStore((s, actor, opts) => { const t = s.update(actor, id, message); out(opts, t, () => fmt(t)); })());

program.command("status <id> <status>").description(`set status: ${STATUSES.join(", ")}`)
  .option("-m, --message <text>")
  .action((id: string, status: string, o: { message?: string }) =>
    withStore((s, actor, opts) => {
      if (!STATUSES.includes(status as Status)) throw new StoreError(`invalid status ${status}`);
      const t = s.setStatus(actor, id, status as Status, o.message);
      out(opts, t, () => fmt(t));
    })());

program.command("move <id>").description("reorder a task within its column, or drop it into another one")
  .option("-s, --status <status>", `one of ${STATUSES.join(", ")}`)
  .option("--before <id>", "place above this task; omit for the bottom of the column")
  .action((id: string, o: { status?: Status; before?: string }) =>
    withStore((s, actor, opts) => {
      if (o.status && !STATUSES.includes(o.status)) throw new StoreError(`invalid status ${o.status}`);
      const t = s.move(actor, id, { status: o.status, before: o.before ?? null });
      out(opts, t, () => fmt(t));
    })());

program.command("done <id>").description("mark a task done")
  .option("-m, --message <text>")
  .action((id: string, o: { message?: string }) =>
    withStore((s, actor, opts) => { const t = s.setStatus(actor, id, "done", o.message); out(opts, t, () => fmt(t)); })());

program.command("delete <id>").description("permanently delete a task and its subtasks; removes the task worktree and local branch, keeps any PR")
  .action((id: string) =>
    withStore((s, actor, opts) => {
      const r = deleteTask(s, actor, id);
      out(opts, r, () => [`deleted ${r.deleted.join(", ")}`, ...r.cleanup].join("\n"));
    })());

program.command("auto-merge <id> <on|off>").description("merge the task's PR automatically once checks pass")
  .action((id: string, value: string) => withStore((s, actor, opts) => {
    if (value !== "on" && value !== "off") throw new StoreError("expected on or off");
    const t = s.setTaskAutoMerge(actor, id, value === "on");
    out(opts, t, () => fmt(t));
  })());

program.command("hooks <id> [json...]").description(`replace the actions a task runs when it finishes; each argument is a JSON hook {on: ${HOOK_TRIGGERS.join("|")}, action: ${HOOK_ACTIONS.join("|")}, target?, args?}; no arguments clears them`)
  .action((id: string, json: string[]) => withStore((s, actor, opts) => {
    const t = s.setHooks(actor, id, parseHooks(json));
    out(opts, t, () => `${fmt(t)}\nhooks:\n${fmtHooks(t)}`);
  })());

program.command("artifact <id> <url>").description("attach a PR, branch, or file link")
  .option("-l, --label <text>")
  .action((id: string, url: string, o: { label?: string }) =>
    withStore((s, actor, opts) => { const t = s.addArtifact(actor, id, url, o.label); out(opts, t, () => fmt(t)); })());

program.command("ask <id> <question>").description("block a task on a human answer")
  .action((id: string, question: string) =>
    withStore((s, actor, opts) => { const t = s.needsHuman(actor, id, question); out(opts, t, () => fmt(t)); })());

program.command("inbox").description("open questions from agents")
  .action(() =>
    withStore((s, _actor, opts) => {
      const qs = s.openQuestions();
      out(opts, qs, () => qs.map((q) => `${q.task_id}  ${q.actor}  ${q.body}`).join("\n") || "inbox empty");
    })());

program.command("launch <id>").description("start an agent via the board server")
  .option("--agent <agent>", "claude or codex; defaults to the task's selection")
  .option("--model <model>", "model ID")
  .action(async (id, { agent, model }) => {
    const opts = program.opts<Opts>();
    const server = serverUrl();
    const response = await fetch(`${server}/api/tasks/${encodeURIComponent(id)}/launch`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ actor: opts.as, agent, model }),
    });
    if (!response.ok) program.error(await response.text());
    const session = await response.json();
    out(opts, session, () => `Started ${session.agent} session ${session.id}`);
  });

program.command("ui").description("interactive board in the terminal, live via the board server")
  .option("-P, --project <name>", "start with this project selected")
  .action(async (o: { project?: string }) => {
    const { runUi } = await import("./ui/App.js");
    try {
      await runUi({ server: serverUrl(), project: o.project });
    } catch (e) {
      program.error(e instanceof Error ? e.message : String(e));
    }
  });

await program.parseAsync();
