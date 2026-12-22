import { AGENTS, StoreError, type Agent } from "./store/types.js";

export const HOOK_TRIGGERS = ["done", "cancelled", "failed"] as const;
export type HookTrigger = (typeof HOOK_TRIGGERS)[number];
export const HOOK_ACTIONS = ["move_task", "message_agent", "launch_task", "run_shell", "post_chat", "webhook", "comment_issue", "comment_jira"] as const;
export type HookAction = (typeof HOOK_ACTIONS)[number];

export interface TaskHook { on: HookTrigger; action: HookAction; target?: string; args?: Record<string, string> }

export const MAX_HOOKS = 20;
// Mirrors MAX_TIMEOUT in shell.ts; kept apart so the browser bundle can import this file.
const MAX_SHELL_TIMEOUT_S = 600;

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

export function hookErrors(input: unknown): string[] {
  if (!Array.isArray(input)) return ["hooks must be an array"];
  if (input.length > MAX_HOOKS) return [`at most ${MAX_HOOKS} hooks per task`];
  const errors: string[] = [];
  input.forEach((h, i) => {
    const where = `hooks[${i}]`;
    if (!isRecord(h)) return errors.push(`${where} must be an object`);
    if (!HOOK_TRIGGERS.includes(h.on as HookTrigger)) errors.push(`${where}: on must be one of ${HOOK_TRIGGERS.join(", ")}`);
    if (!HOOK_ACTIONS.includes(h.action as HookAction)) return errors.push(`${where}: action must be one of ${HOOK_ACTIONS.join(", ")}`);
    if (h.target !== undefined && typeof h.target !== "string") errors.push(`${where}: target must be a string`);
    if (h.args !== undefined && (!isRecord(h.args) || Object.values(h.args).some((v) => typeof v !== "string"))) return errors.push(`${where}: args must map names to strings`);
    const target = typeof h.target === "string" ? h.target.trim() : "";
    const args = (h.args ?? {}) as Record<string, string>;
    const need = (what: string, ok: boolean) => { if (!ok) errors.push(`${where}: ${h.action} needs ${what}`); };
    switch (h.action as HookAction) {
      case "move_task":
        need("a target task id", !!target);
        if (args.status !== undefined && args.status !== "todo" && args.status !== "in_progress") errors.push(`${where}: move_task status must be todo or in_progress`);
        break;
      case "message_agent": need("a target task id", !!target); need("args.message", !!args.message?.trim()); break;
      case "launch_task":
        need("a target task id", !!target);
        if (args.agent !== undefined && !AGENTS.includes(args.agent as Agent)) errors.push(`${where}: agent must be ${AGENTS.join(" or ")}`);
        break;
      case "run_shell":
        need("args.command", !!args.command?.trim());
        if (args.timeout_seconds !== undefined && !(Number(args.timeout_seconds) >= 1 && Number(args.timeout_seconds) <= MAX_SHELL_TIMEOUT_S)) errors.push(`${where}: timeout_seconds must be 1..${MAX_SHELL_TIMEOUT_S}`);
        break;
      case "post_chat": need("args.message", !!args.message?.trim()); break;
      case "webhook": need("an http(s) target URL", /^https?:\/\//.test(target)); break;
      case "comment_issue": case "comment_jira": break;
    }
  });
  return errors;
}

export function validateHooks(input: unknown): TaskHook[] {
  const errors = hookErrors(input);
  if (errors.length) throw new StoreError(`invalid hooks: ${errors.join("; ")}`);
  return (input as TaskHook[]).map((h) => ({ on: h.on, action: h.action, ...(h.target?.trim() && { target: h.target.trim() }), ...(h.args && Object.keys(h.args).length && { args: h.args }) }));
}

export const describeHook = (h: TaskHook): string => {
  const a = h.args ?? {};
  switch (h.action) {
    case "move_task": return `move #${h.target} to ${a.status ?? "todo"}`;
    case "message_agent": return `message agent of #${h.target}`;
    case "launch_task": return `launch #${h.target}${a.agent ? ` with ${a.agent}` : ""}`;
    case "run_shell": return `run \`${a.command}\``;
    case "post_chat": return "post to chat";
    case "webhook": return `call ${h.target}`;
    case "comment_issue": return "comment on the source issue";
    case "comment_jira": return `comment on the Jira issue${a.transition ? ` and move it to ${a.transition}` : ""}`;
  }
};
