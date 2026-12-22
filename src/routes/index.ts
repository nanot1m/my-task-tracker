import type { IncomingMessage, ServerResponse } from "node:http";
import { notFound, type AppContext, type Resource } from "./context.js";
import { system } from "./system.js";
import { github } from "./github.js";
import { projects } from "./projects.js";
import { git } from "./git.js";
import { shell } from "./shell.js";
import { canvas } from "./canvas.js";
import { chat } from "./chat.js";
import { polls } from "./polls.js";
import { sessions } from "./sessions.js";
import { tasks } from "./tasks.js";
import { workflows } from "./workflows.js";
import { skills } from "./skills.js";
import { open } from "./open.js";
import { jira } from "./jira.js";

const resources: Resource[] = [system, github, jira, projects, skills, git, shell, open, canvas, chat, polls, sessions, tasks, workflows];

export const handleApi = async (ctx: AppContext, req: IncomingMessage, res: ServerResponse, path: string) => {
  const url = new URL(req.url ?? "/", "http://x");
  const r = { req, res, method: req.method ?? "GET", path, url, ctx };
  for (const resource of resources) if (await resource(r)) return;
  notFound(res);
};
