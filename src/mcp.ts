#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Store, StoreError, STATUSES } from "./store.js";
import { defaultActor, defaultDbPath } from "./config.js";

const store = new Store(defaultDbPath());
const actor = defaultActor();

const server = new McpServer({ name: "my-task-tracker", version: "0.1.0" });

const run = (fn: () => unknown) => {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(fn(), null, 2) }] };
  } catch (e) {
    if (e instanceof StoreError) return { isError: true, content: [{ type: "text" as const, text: e.message }] };
    throw e;
  }
};

server.registerTool("list_projects", {
  description: "List projects. Each project is a repository on disk; every root task belongs to one and agents run inside it.",
  inputSchema: {},
}, () => run(() => store.projects()));

server.registerTool("list_tasks", {
  description: "List tasks. Filter by status, assignee, or project (name or id). Use mine=true for tasks assigned to you.",
  inputSchema: { status: z.enum(STATUSES).optional(), assignee: z.string().optional(), mine: z.boolean().optional(), project: z.string().optional() },
}, ({ status, assignee, mine, project }) => run(() => store.list({ status, assignee: mine ? actor : assignee, project_id: project ? store.resolveProject(project).id : undefined })));

server.registerTool("get_task", {
  description: "Get a task with its full event log.",
  inputSchema: { id: z.string() },
}, ({ id }) => run(() => ({ ...store.get(id), events: store.events(id) })));

server.registerTool("task_tree", {
  description: "Tasks as a tree. Pass a root id to see one goal and everything spawned under it.",
  inputSchema: { root_id: z.string().optional() },
}, ({ root_id }) => run(() => store.tree(root_id)));

server.registerTool("create_task", {
  description: "Create a task. A root task needs a project (name or id) unless only one project exists. Set parent_id when the task is follow-up or a subtask of another, so it shows under that goal and inherits its project. Leave assignee empty unless you intend to do it yourself.",
  inputSchema: {
    title: z.string(),
    description: z.string().optional(),
    project: z.string().optional(),
    parent_id: z.string().optional(),
    assignee: z.string().optional(),
  },
}, (input) => run(() => store.create(actor, input)));

server.registerTool("claim_task", {
  description: "Take a task: assigns it to you and marks it in progress.",
  inputSchema: { id: z.string() },
}, ({ id }) => run(() => store.claim(actor, id)));

server.registerTool("release_task", {
  description: "Give a task back so someone else can take it.",
  inputSchema: { id: z.string() },
}, ({ id }) => run(() => store.release(actor, id)));

server.registerTool("post_update", {
  description: "Post a one-line progress update. Do this whenever you finish a meaningful step; it is what humans see on the board.",
  inputSchema: { id: z.string(), message: z.string() },
}, ({ id, message }) => run(() => store.update(actor, id, message)));

server.registerTool("set_status", {
  description: "Change task status. Use done when finished, cancelled when it should not happen.",
  inputSchema: { id: z.string(), status: z.enum(STATUSES), message: z.string().optional() },
}, ({ id, status, message }) => run(() => store.setStatus(actor, id, status, message)));

server.registerTool("add_artifact", {
  description: "Attach a link to something you produced: a PR, branch, file, or doc.",
  inputSchema: { id: z.string(), url: z.string(), label: z.string().optional() },
}, ({ id, url, label }) => run(() => store.addArtifact(actor, id, url, label)));

server.registerTool("ask_human", {
  description: "Block the task on a question only a human can answer. Keep working on other things if you can.",
  inputSchema: { id: z.string(), question: z.string() },
}, ({ id, question }) => run(() => store.needsHuman(actor, id, question)));

const serverUrl = process.env.TT_SERVER_URL ?? "http://localhost:4747";
const board = async (path: string) => {
  let r: Response;
  try {
    r = await fetch(`${serverUrl}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ actor }) });
  } catch {
    return { isError: true, content: [{ type: "text" as const, text: `board server not reachable at ${serverUrl}; start it with tt-serve` }] };
  }
  const body = await r.text();
  return { isError: !r.ok, content: [{ type: "text" as const, text: body }] };
};

server.registerTool("launch_agent", {
  description: "Start a Claude Code agent session on a task. The agent claims the task, works in a branch, and reports back on the board. Fails if concurrency caps are reached.",
  inputSchema: { id: z.string() },
}, ({ id }) => board(`/api/tasks/${id}/launch`));

server.registerTool("stop_agent", {
  description: "Stop the agent session running on a task.",
  inputSchema: { id: z.string() },
}, ({ id }) => board(`/api/tasks/${id}/stop`));

const transport = new StdioServerTransport();
await server.connect(transport);
process.on("SIGINT", () => { store.close(); process.exit(0); });
