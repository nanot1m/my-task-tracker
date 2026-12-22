#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Store, StoreError, STATUSES, AGENTS } from "./store.js";
import { defaultActor, defaultDbPath, serverUrl as resolveServerUrl } from "./config.js";
import { readSessionLog } from "./log.js";
import { deleteTask } from "./delete.js";
import { cloneRepo, defaultDestinationDir, parseRepo } from "./github.js";
import { elementsOf, summarizeCanvas } from "./canvas.js";
import { ARROWHEADS, FILL_STYLES, FONT_FAMILIES, ROUNDNESS, SHAPE_ROLES, STROKE_STYLES, TEXT_ALIGNS, TEXT_ROLES, VERTICAL_ALIGNS } from "./canvas-style.js";
import { getSkill, listSkills } from "./skills/registry.js";
import { WORKFLOW_TEMPLATES } from "./workflow.js";
import { HOOK_ACTIONS, HOOK_TRIGGERS, validateHooks } from "./hooks.js";
import { importFromGitHub } from "./issues.js";
import { importFromJira, jiraSession } from "./jira-import.js";
import { JiraConnector } from "./jira/connector.js";
import { defaultSecrets } from "./secrets.js";

const store = new Store(defaultDbPath());
const actor = defaultActor();
// Limit the tools registered by the planner's MCP process, including direct calls.
const access = process.env.TT_BOARD_ACCESS ?? "manage";
const shell = access === "shell";
const manage = access === "default" || access === "manage" || shell;
const plan = manage || access === "plan";

const server = new McpServer({ name: "my-task-tracker", version: "0.1.0" });

const run = (fn: () => unknown) => {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(fn(), null, 2) }] };
  } catch (e) {
    if (e instanceof StoreError) return { isError: true, content: [{ type: "text" as const, text: e.message }] };
    throw e;
  }
};
const runAsync = async (fn: () => Promise<unknown>) => {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await fn(), null, 2) }] };
  } catch (e) {
    if (e instanceof StoreError) return { isError: true, content: [{ type: "text" as const, text: e.message }] };
    throw e;
  }
};

server.registerTool("list_projects", {
  annotations: { readOnlyHint: true, openWorldHint: false },
  description: "List projects. Each project is a repository on disk; every root task belongs to one and agents run inside it.",
  inputSchema: {},
}, () => run(() => store.projects()));

server.registerTool("list_tasks", {
  annotations: { readOnlyHint: true, openWorldHint: false },
  description: "List tasks in board order (top of each column first; the order is the priority). Filter by status, assignee, or project (name or id). Use mine=true for tasks assigned to you.",
  inputSchema: { status: z.enum(STATUSES).optional(), assignee: z.string().optional(), mine: z.boolean().optional(), project: z.string().optional() },
}, ({ status, assignee, mine, project }) => run(() => store.list({ status, assignee: mine ? actor : assignee, project_id: project ? store.resolveProject(project).id : undefined })));

server.registerTool("get_task", {
  annotations: { readOnlyHint: true, openWorldHint: false },
  description: "Get a task with its full event log.",
  inputSchema: { id: z.string() },
}, ({ id }) => run(() => ({ ...store.get(id), events: store.events(id) })));

server.registerTool("task_tree", {
  annotations: { readOnlyHint: true, openWorldHint: false },
  description: "Tasks as a tree. Pass a root id to see one goal and everything spawned under it.",
  inputSchema: { root_id: z.string().optional() },
}, ({ root_id }) => run(() => store.tree(root_id)));

const hookSchema = z.object({
  on: z.enum(HOOK_TRIGGERS).describe("done or cancelled when the task closes; failed when one of its sessions or its workflow run fails"),
  action: z.enum(HOOK_ACTIONS),
  target: z.string().optional().describe("task id for move_task, message_agent, launch_task; URL for webhook; optional cwd for run_shell"),
  args: z.record(z.string(), z.string()).optional().describe("move_task: status todo|in_progress; message_agent, post_chat: message; launch_task: agent, model; run_shell: command, timeout_seconds; webhook: method, body"),
});
const HOOKS_HELP = "Each hook runs once per completion signal and is logged as a task event; failures never block the task.";

if (plan) server.registerTool("create_task", {
  description: "Create a task. A root task needs a project (name or id) unless only one project exists. Set parent_id when the task is follow-up or a subtask of another, so it shows under that goal and inherits its project. Leave assignee empty unless you intend to do it yourself. New tasks start in backlog; pass status todo only when the work is ready for an agent to pick up automatically. Order subtasks with depends_on (ids of sibling tasks): a task is scheduled only after every task it depends on is done, so a chain of depends_on runs children one after another. A parent never runs while a subtask is unfinished: Run on it schedules the ready subtasks, and once the last subtask is done or cancelled the parent moves to Todo for a single verification session.",
  inputSchema: {
    title: z.string(),
    description: z.string().optional(),
    project: z.string().optional(),
    parent_id: z.string().optional(),
    depends_on: z.array(z.string()).optional(),
    assignee: z.string().optional(),
    status: z.enum(["backlog", "todo"]).optional(),
    auto_merge: z.boolean().optional().describe("Squash-merge the task's PR automatically once checks pass; defaults to the project's auto-merge toggle"),
    agent: z.enum(AGENTS).optional().describe("Agent that runs this task and, unless they choose their own, its subtasks"),
    model: z.string().optional().describe("Model for that agent; omit for its default"),
    hooks: z.array(hookSchema).optional().describe(HOOKS_HELP),
  },
}, (input) => run(() => store.create(actor, input)));

if (plan) server.registerTool("import_issues", {
  description: "Create tasks from the project's GitHub issues via gh. Pass ids, or at least one filter to import every matching issue. Each task gets type issue, the issue body plus a Source line as description, and a source link; issues already imported are skipped and listed under skipped. Tasks start in backlog unless status is todo.",
  inputSchema: {
    project: z.string().optional().describe("Project name or id; required with more than one project"),
    ids: z.array(z.number().int().positive()).optional().describe("Issue numbers"),
    text: z.string().optional().describe("Matched against number, title and body"),
    labels: z.array(z.string()).optional().describe("Every label must be present"),
    assignee: z.string().optional(),
    milestone: z.string().optional(),
    state: z.enum(["open", "closed", "all"]).optional().describe("Defaults to open"),
    status: z.enum(["backlog", "todo"]).optional(),
    comment: z.boolean().optional().describe("Comment on the issue with the PR link when the task is done"),
  },
}, (input) => runAsync(async () => {
  const all = store.projects();
  const project = input.project ? store.resolveProject(input.project) : all.length === 1 ? all[0]! : null;
  if (!project) throw new StoreError(`project is required; known: ${all.map((p) => p.name).join(", ")}`);
  return importFromGitHub(store, actor, project, input);
}));

if (plan) server.registerTool("import_jira_issues", {
  annotations: { openWorldHint: true },
  description: "Create tasks from Jira issues. Pass keys, a JQL query, or at least one filter; filters are ANDed with the query. Each task gets type jira, title \"<KEY> <summary>\", the rendered description plus type, priority, labels and a Source line, and a source link; issues already imported are skipped and listed under skipped. Tasks start in backlog unless status is todo. The project must be connected to Jira under project settings.",
  inputSchema: {
    project: z.string().optional().describe("Tracker project name or id; required with more than one project"),
    keys: z.array(z.string()).optional().describe("Issue keys such as ABC-123"),
    jql: z.string().optional().describe("Free-form JQL; ordered by updated desc unless it orders itself"),
    jira_project: z.string().optional().describe("Jira project key or name"),
    type: z.string().optional().describe("Issue type name"),
    status_category: z.enum(["new", "indeterminate", "done"]).optional().describe("To Do, In Progress or Done"),
    assignee: z.string().optional().describe("Account id, name, me or none"),
    sprint: z.string().optional().describe("Sprint name, or open, future or none"),
    labels: z.array(z.string()).optional().describe("Every label must be present"),
    text: z.string().optional().describe("Full-text search"),
    status: z.enum(["backlog", "todo"]).optional(),
    comment: z.boolean().optional().describe("Comment on the issue with the PR link when the task is done"),
    transition: z.string().optional().describe("With comment: Jira status to transition the issue to when the task is done"),
  },
}, ({ project: ref, jira_project, ...input }) => runAsync(async () => {
  const all = store.projects();
  const project = ref ? store.resolveProject(ref) : all.length === 1 ? all[0]! : null;
  if (!project) throw new StoreError(`project is required; known: ${all.map((p) => p.name).join(", ")}`);
  return importFromJira(store, actor, project, { ...input, project: jira_project }, () => jiraSession(new JiraConnector({ secrets: defaultSecrets(), store }), project));
}));

if (plan) server.registerTool("set_hooks", {
  description: `Replace the actions a task runs when it finishes. ${HOOKS_HELP} Pass an empty list to remove them.`,
  inputSchema: { id: z.string(), hooks: z.array(hookSchema) },
}, ({ id, hooks }) => run(() => store.setHooks(actor, id, validateHooks(hooks))));

if (manage) server.registerTool("claim_task", {
  description: "Take a task: assigns it to you and marks it in progress.",
  inputSchema: { id: z.string() },
}, ({ id }) => run(() => store.claim(actor, id)));

if (manage) server.registerTool("release_task", {
  description: "Give a task back so someone else can take it.",
  inputSchema: { id: z.string() },
}, ({ id }) => run(() => store.release(actor, id)));

if (plan) server.registerTool("post_update", {
  description: "Post a one-line progress update. Do this whenever you finish a meaningful step; it is what humans see on the board.",
  inputSchema: { id: z.string(), message: z.string() },
}, ({ id, message }) => run(() => store.update(actor, id, message)));

if (manage) server.registerTool("set_status", {
  description: "Change task status. Use done when finished, cancelled when it should not happen.",
  inputSchema: { id: z.string(), status: z.enum(STATUSES), message: z.string().optional() },
}, ({ id, status, message }) => run(() => store.setStatus(actor, id, status, message)));

if (plan) server.registerTool("move_task", {
  description: "Reorder a task within its column or drop it into another status. The column order is the pickup priority: top first. before is the id of the task to place above; omit it for the bottom of the column. Moving a parent between backlog and todo takes its unfinished unassigned subtasks along; the result lists them in moved.",
  inputSchema: { id: z.string(), status: z.enum(STATUSES).optional(), before: z.string().optional() },
}, ({ id, status, before }) => run(() => store.move(actor, id, { status, before: before ?? null })));

if (plan) server.registerTool("set_dependencies", {
  description: "Replace the tasks a task waits for. depends_on lists sibling task ids that must be done before it is scheduled; pass an empty list to let it run in any order.",
  inputSchema: { id: z.string(), depends_on: z.array(z.string()) },
}, ({ id, depends_on }) => run(() => store.setDependencies(actor, id, depends_on)));

if (manage) server.registerTool("add_artifact", {
  description: "Attach something you produced: a PR or other URL, a branch name, or the path of a file under the project or your worktree (absolute, or relative to the worktree). Humans can preview files from the board. A GitHub pull request URL moves the task to review.",
  inputSchema: { id: z.string(), url: z.string(), label: z.string().optional() },
}, ({ id, url, label }) => run(() => store.addArtifact(actor, id, url, label)));

if (manage) server.registerTool("ask_human", {
  description: "Block the task on a question only a human can answer. Keep working on other things if you can.",
  inputSchema: { id: z.string(), question: z.string() },
}, ({ id, question }) => run(() => store.needsHuman(actor, id, question)));

if (manage) server.registerTool("ask_poll", {
  description: "Block the task on a poll: a question with 2 or more options for humans to vote on. Set multi=true to allow several choices. The chosen option(s) come back as a message when a human closes the poll, so stop and wait after calling this.",
  inputSchema: { id: z.string(), question: z.string(), options: z.array(z.string()).min(2), multi: z.boolean().optional() },
}, ({ id, question, options, multi }) => run(() => store.createPoll(actor, id, question, options, multi ?? false)));

if (manage) server.registerTool("report_outcome", {
  description: "Report how your workflow step went. Only for sessions started as a step of a task workflow (the prompt says so): outcome is the label the workflow branches on (for a test step: passed or failed; otherwise done unless the step says what to report), summary is one line for the step history. Call it right before you stop.",
  inputSchema: { id: z.string(), outcome: z.string(), summary: z.string().optional() },
}, ({ id, outcome, summary }) => run(() => store.reportStepOutcome(actor, id, outcome, summary)));

server.registerTool("list_skills", {
  annotations: { readOnlyHint: true, openWorldHint: false },
  description: "List skills: vendored presets (Matt Pocock's skills, read-only) and the project's custom skills. With a project (name or id), each entry says whether it is enabled there; enabled skills are installed into every agent worktree for that project (.claude/skills for Claude Code, .agents/skills plus an AGENTS.md section for Codex).",
  inputSchema: { project: z.string().optional() },
}, ({ project }) => run(() => listSkills(store, project ? store.resolveProject(project).id : null)));

server.registerTool("get_skill", {
  annotations: { readOnlyHint: true, openWorldHint: false },
  description: "Read a skill's SKILL.md body and the list of its supporting files. Ids come from list_skills (preset:<name> or project:<id>).",
  inputSchema: { id: z.string(), project: z.string().optional() },
}, ({ id, project }) => run(() => getSkill(store, id, project ? store.resolveProject(project).id : null)));

server.registerTool("read_canvas", {
  annotations: { readOnlyHint: true, openWorldHint: false },
  description: "Read a project's canvas (Excalidraw drawing). Returns a summary: standalone text, labelled shapes, arrows as from/to between labelled elements, frames and groups; each entry carries a brief style (role preset or non-default tokens) when styled. Set raw=true to also get the full element list (can be large). No PNG rendering: Excalidraw's export needs a browser DOM.",
  inputSchema: { project: z.string(), raw: z.boolean().optional() },
}, ({ project, raw }) => run(() => {
  const canvas = store.getCanvas(store.resolveProject(project).id);
  return { project_id: canvas.project_id, updated_at: canvas.updated_at, summary: summarizeCanvas(canvas.document), ...(raw ? { elements: elementsOf(canvas.document) } : {}) };
}));

server.registerTool("list_workflows", {
  annotations: { readOnlyHint: true, openWorldHint: false },
  description: "List a project's workflows (name, version, node count) plus the built-in templates (simple, plan-first, tdd-loop) that save_workflow can start from. The project's default_workflow_id marks which one new tasks use.",
  inputSchema: { project: z.string() },
}, ({ project }) => run(() => {
  const p = store.resolveProject(project);
  return {
    default_workflow_id: p.default_workflow_id,
    workflows: store.workflows(p.id).map(({ document, ...w }) => ({ ...w, nodes: document.nodes.length })),
    templates: WORKFLOW_TEMPLATES.map(({ name, description }) => ({ name, description })),
  };
}));

server.registerTool("get_workflow", {
  annotations: { readOnlyHint: true, openWorldHint: false },
  description: "Get a workflow document (entry, nodes, edges with conditions) and its version history. Pass version to read an earlier revision. Pass template instead of id to read a built-in template.",
  inputSchema: { id: z.string().optional(), version: z.number().int().optional(), template: z.string().optional() },
}, ({ id, version, template }) => run(() => {
  if (template) return WORKFLOW_TEMPLATES.find((t) => t.name === template) ?? (() => { throw new StoreError(`unknown template ${template}`); })();
  if (!id) throw new StoreError("id or template is required");
  return { ...store.getWorkflow(id, version), versions: store.workflowVersions(id) };
}));

if (plan) server.registerTool("save_workflow", {
  description: "Create or update a workflow. Without id: creates one in the project, from document or from a built-in template (name defaults to the template's). With id: updates name, description and/or document; a changed document bumps the version and keeps the previous one. The document is validated: one entry node with no incoming edges, every other node reachable, edges between existing nodes, conditions matching the node they leave (tests_passed/tests_failed after test, pr_mergeable after open_pr or resolve_conflicts, human_answer after ask_human, iterations_below after loop).",
  inputSchema: { id: z.string().optional(), project: z.string().optional(), name: z.string().optional(), description: z.string().optional(), template: z.string().optional(), document: z.record(z.string(), z.unknown()).optional() },
}, ({ id, project, name, description, template, document }) => run(() => {
  if (id) return store.saveWorkflow(actor, id, { name, description, document });
  if (!project) throw new StoreError("project is required to create a workflow");
  return store.createWorkflow(actor, store.resolveProject(project).id, { name, description, document, template });
}));

if (plan) server.registerTool("duplicate_workflow", {
  description: "Copy a workflow within its project under a new name (defaults to '<name> copy').",
  inputSchema: { id: z.string(), name: z.string().optional() },
}, ({ id, name }) => run(() => store.duplicateWorkflow(actor, id, name)));

if (manage) server.registerTool("delete_workflow", {
  annotations: { destructiveHint: true },
  description: "Delete a workflow and its version history. Tasks that used it and the project default fall back to the plain launch.",
  inputSchema: { id: z.string() },
}, ({ id }) => run(() => store.deleteWorkflow(id)));

const serverUrl = resolveServerUrl();
const board = async (path: string, payload: object = {}, method = "POST") => {
  let r: Response;
  try {
    r = await fetch(`${serverUrl}${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ actor, ...payload }) });
  } catch {
    return { isError: true, content: [{ type: "text" as const, text: `board server not reachable at ${serverUrl}; start it with tt-serve` }] };
  }
  const body = await r.text();
  return { isError: !r.ok, content: [{ type: "text" as const, text: body }] };
};

const shape = z.enum(["rectangle", "ellipse", "diamond"]);
const arrowhead = z.enum(ARROWHEADS as [string, ...string[]]).optional();
const canvasStyle = z.object({
  role: z.enum([...TEXT_ROLES, ...SHAPE_ROLES]).optional().describe("Named preset; text roles title|subtitle|note|caption, shape roles primary|secondary|muted|success|warning|danger|container. Explicit fields below override the preset."),
  strokeColor: z.string().optional(), backgroundColor: z.string().optional(),
  fillStyle: z.enum(FILL_STYLES as [string, ...string[]]).optional(), strokeWidth: z.number().optional(), strokeStyle: z.enum(STROKE_STYLES as [string, ...string[]]).optional(),
  roughness: z.number().min(0).max(2).optional(), roundness: z.enum(ROUNDNESS as [string, ...string[]]).optional(), opacity: z.number().min(0).max(100).optional(),
  startArrowhead: arrowhead, endArrowhead: arrowhead,
  fontSize: z.number().optional(), fontFamily: z.enum(FONT_FAMILIES as [string, ...string[]]).optional(),
  textAlign: z.enum(TEXT_ALIGNS as [string, ...string[]]).optional(), verticalAlign: z.enum(VERTICAL_ALIGNS as [string, ...string[]]).optional(),
}).optional().describe("Shape fields apply to the shape or arrow, text fields to the text or label");
const canvasOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add_text"), text: z.string(), x: z.number().optional(), y: z.number().optional(), style: canvasStyle }),
  z.object({ op: z.literal("add_shape"), shape, label: z.string().optional(), x: z.number().optional(), y: z.number().optional(), width: z.number().optional(), height: z.number().optional(), style: canvasStyle }),
  z.object({ op: z.literal("add_arrow"), from: z.string(), to: z.string(), label: z.string().optional(), style: canvasStyle }),
  z.object({ op: z.literal("update"), id: z.string(), label: z.string().optional(), x: z.number().optional(), y: z.number().optional(), style: canvasStyle }),
  z.object({ op: z.literal("delete"), id: z.string() }),
  z.object({ op: z.literal("clear") }),
]);

if (plan) server.registerTool("write_canvas", {
  description: "Draw on a project's canvas (Excalidraw). ops run in order: add_text {text,x?,y?,style?}; add_shape {shape: rectangle|ellipse|diamond, label?, x?, y?, width?, height?, style?}; add_arrow {from, to, label?, style?} where from/to are element ids or labels; update {id, label?, x?, y?, style?}; delete {id}; clear. style: {role?} picks a preset (text: title|subtitle|note|caption; shapes/arrows: primary|secondary|muted|success|warning|danger|container, all legible in light and dark themes) or raw fields: strokeColor, backgroundColor, fillStyle solid|hachure|cross-hatch, strokeWidth, strokeStyle solid|dashed|dotted, roughness 0-2, roundness sharp|round, opacity 0-100, startArrowhead/endArrowhead arrow|bar|dot|triangle|none; text: fontSize, fontFamily hand-drawn|normal|code, textAlign, verticalAlign, strokeColor. The top-level style is the default for every op in the batch. Omitted positions are laid out on a grid. Returns the ids of created elements (a labelled shape creates the shape then its text). Open canvas pages update live.",
  inputSchema: { project: z.string(), ops: z.array(canvasOp).min(1), style: canvasStyle.describe("Default style for every op in this batch; per-op style overrides it") },
}, ({ project, ops, style }) => board(`/api/projects/${encodeURIComponent(project)}/canvas`, { ops, ...(style ? { style } : {}) }, "PATCH"));

server.registerTool("list_sessions", {
  annotations: { readOnlyHint: true, openWorldHint: false },
  description: "Agent sessions for a task, oldest first: status, pid, exit code, working directory.",
  inputSchema: { id: z.string() },
}, ({ id }) => run(() => store.sessionsForTask(id)));

server.registerTool("agent_log", {
  annotations: { readOnlyHint: true, openWorldHint: false },
  description: "Read the transcript of a task's latest agent session: what it said, which tools it called, errors, and how it finished. Use this to diagnose a silent or stuck agent.",
  inputSchema: { id: z.string(), tail: z.number().int().min(1).max(200).optional() },
}, ({ id, tail }) => run(() => {
  const s = store.sessionsForTask(id).at(-1);
  if (!s) throw new StoreError(`task ${id} has no agent sessions`);
  const { lines } = readSessionLog(s.id);
  return { session: s, lines: lines.slice(-(tail ?? 40)) };
}));

if (manage) server.registerTool("delete_task", {
  annotations: { destructiveHint: true },
  description: "Permanently delete a task together with its subtasks, event log, polls and session records. Fails while any of them has a running session. Also removes the task's worktree and local branch; any GitHub PR is left as is. Logged in the project git events. Prefer set_status cancelled unless the task was created by mistake.",
  inputSchema: { id: z.string() },
}, ({ id }) => run(() => deleteTask(store, actor, id)));

if (manage) server.registerTool("import_project", {
  annotations: { openWorldHint: true },
  description: "Clone a GitHub repository with gh (SSH or HTTPS per gh config) and register it as a project. Accepts a URL or owner/name. Clones into dir/<name>; dir defaults to the parent folder of the most recent project, else ~/dev. Fails when gh is missing or not logged in (the result names the command to fix it), or when the destination exists; a failed clone is removed. Set install=true to install dependencies afterwards.",
  inputSchema: { repo: z.string(), dir: z.string().optional(), name: z.string().optional().describe("Project name; defaults to the repository name"), install: z.boolean().optional() },
}, async ({ repo, dir, name, install }) => {
  const output: string[] = [];
  try {
    const projectName = name ?? parseRepo(repo).name;
    if (store.findProject(projectName)) throw new StoreError(`project ${projectName} already exists`);
    const r = await cloneRepo(repo, { dir: dir ?? defaultDestinationDir(store.projects()), install, projects: store.projects(), onEvent: (e) => { if (e.type === "status") output.push(e.message); } });
    const project = store.addProject(projectName, r.path);
    return { content: [{ type: "text" as const, text: JSON.stringify({ project, branch: r.branch, remote: r.remote, manager: r.manager, install: r.install, log: output }, null, 2) }] };
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    const fix = (e as { fix?: string | null }).fix;
    return { isError: true, content: [{ type: "text" as const, text: fix ? `${e.message}; run: ${fix}` : e.message }] };
  }
});

if (manage) server.registerTool("unassign_task", {
  description: "Clear a task's assignee so it can be taken or launched again. Use when the assignee's session is dead.",
  inputSchema: { id: z.string() },
}, ({ id }) => run(() => store.unassign(actor, id)));

if (manage) server.registerTool("launch_agent", {
  description: "Start an agent session on a task: Claude Code or OpenAI Codex CLI, defaulting to the agent and model set on the task or its parent, then Claude Code. The agent claims the task, works in a branch, and reports back on the board. When every agent slot is busy the task is queued instead (result has queued: true and its position) and starts as soon as a slot frees.",
  inputSchema: { id: z.string(), agent: z.enum(AGENTS).optional(), model: z.string().optional() },
}, ({ id, agent, model }) => board(`/api/tasks/${id}/launch`, { agent, model }));

if (manage) server.registerTool("message_agent", {
  description: "Send a message to the agent working a task: resolve conflicts, address review comments, change approach. Delivered when its current run ends, or resumes the agent in its worktree if it has finished.",
  inputSchema: { id: z.string(), message: z.string() },
}, ({ id, message }) => board(`/api/tasks/${id}/message`, { message }));

if (manage) server.registerTool("stop_agent", {
  description: "Stop the agent session running on a task.",
  inputSchema: { id: z.string() },
}, ({ id }) => board(`/api/tasks/${id}/stop`));

if (shell) server.registerTool("run_shell", {
  annotations: { destructiveHint: true, openWorldHint: true },
  description: "Run a shell command for project maintenance (git worktree prune, git pull, gh pr list, npm scripts). Runs in the project's main checkout, or in cwd when given: an absolute path, or a path relative to the checkout, inside the project or the tracker's worktrees dir. Uses the user's login shell PATH. Returns exit code, stdout and stderr (64 KB each); the command and its output are also shown in the chat and logged in the project git events. Default timeout 60 s, max 600 s. Destructive commands aimed outside the project are refused.",
  inputSchema: { project: z.string(), command: z.string(), cwd: z.string().optional(), timeout_seconds: z.number().int().min(1).max(600).optional() },
}, ({ project, command, cwd, timeout_seconds }) => board(`/api/projects/${encodeURIComponent(project)}/shell`, { command, cwd, timeoutMs: timeout_seconds === undefined ? undefined : timeout_seconds * 1000 }));

const transport = new StdioServerTransport();
await server.connect(transport);
process.on("SIGINT", () => { store.close(); process.exit(0); });
