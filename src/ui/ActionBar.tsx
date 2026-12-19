import { useEffect, useState, type ReactNode } from "react";
import { Box, Text, type Key } from "ink";
import type { BoardTask, Project } from "../store.js";
import {
  ACTIONS, Mutations, actionForKey, availableActions, confirmMessage, cycleAgent, cycleModel, cycleProject,
  emptyForm, helpBar, launchLabel, perform, submitForm, type ActionId, type Column, type CreateForm, type LaunchChoice,
} from "./actions.js";

type Mode =
  | { kind: "idle" }
  | { kind: "confirm"; action: ActionId; task: BoardTask; column?: Column; message: string }
  | { kind: "launch"; action: "run" | "resolve"; task: BoardTask; choice: LaunchChoice }
  | { kind: "create"; form: CreateForm };

export interface TaskActionsInput {
  api: Mutations;
  selected: BoardTask | null;
  column?: Column;
  moving?: number;
  projects: Project[];
  projectId: string | null;
  color: boolean;
}

export interface TaskActions {
  active: boolean;
  overlayHeight: number;
  busy: boolean;
  error: string | null;
  help: string;
  overlay: ReactNode;
  onInput: (input: string, key: Key) => boolean;
}

export const HELP = {
  confirm: "y/Enter confirm · any other key cancel",
  launch: "a agent · m/M model · Enter start · Esc cancel",
  create: "Tab title/description · ⌥Enter newline · ^P project · ^R ready toggle · Enter save · Esc cancel",
};

export function useTaskActions({ api, selected, column, moving = 0, projects, projectId, color }: TaskActionsInput): TaskActions {
  const [mode, setMode] = useState<Mode>({ kind: "idle" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codexModels, setCodexModels] = useState<string[]>([]);
  useEffect(() => { void api.codexModels().then(setCodexModels); }, [api]);

  const attempt = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    let ok = true;
    try { await work(); } catch (e) { ok = false; setError(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
    return ok;
  };
  const run = async (p: Parameters<typeof perform>[1]) => { await attempt(() => perform(api, p)); setMode({ kind: "idle" }); };
  const submit = async (f: CreateForm) => { if (await attempt(() => submitForm(api, f, projects))) setMode({ kind: "idle" }); };

  const start = (action: ActionId) => {
    if (action === "new" || action === "subtask") {
      const project = projects.find((p) => p.id === projectId) ?? null;
      setMode({ kind: "create", form: emptyForm(action === "subtask" ? selected : null, project) });
      return;
    }
    if (!selected) return;
    if (action === "run" || action === "resolve") {
      setMode({ kind: "launch", action, task: selected, choice: { agent: "claude", model: "" } });
      return;
    }
    const message = confirmMessage(action, selected);
    if (message) setMode({ kind: "confirm", action, task: selected, column, message });
    else void run({ action, task: selected, column });
  };

  const onInput = (input: string, key: Key): boolean => {
    if (busy) return true;
    if (mode.kind === "confirm") {
      if (input === "y" || input === "Y" || key.return) void run({ action: mode.action, task: mode.task, column: mode.column });
      else setMode({ kind: "idle" });
      return true;
    }
    if (mode.kind === "launch") {
      if (key.escape || input === "q") setMode({ kind: "idle" });
      else if (key.return) void run({ action: mode.action, task: mode.task, launch: mode.choice });
      else if (input === "a" || key.tab) setMode({ ...mode, choice: cycleAgent(mode.choice) });
      else if (input === "m" || key.downArrow || key.rightArrow) setMode({ ...mode, choice: cycleModel(mode.choice, codexModels) });
      else if (input === "M" || key.upArrow || key.leftArrow) setMode({ ...mode, choice: cycleModel(mode.choice, codexModels, -1) });
      return true;
    }
    if (mode.kind === "create") {
      const f = mode.form;
      const set = (form: CreateForm) => setMode({ kind: "create", form });
      if (key.escape) setMode({ kind: "idle" });
      else if (key.return && key.meta) set({ ...f, description: f.description + "\n", field: "description" });
      else if (key.return) void submit(f);
      else if (key.tab) set({ ...f, field: f.field === "title" ? "description" : "title" });
      else if (key.ctrl && input === "p") set(cycleProject(f, projects));
      else if (key.ctrl && input === "r") set({ ...f, ready: !f.ready });
      else if (key.backspace || key.delete) set({ ...f, [f.field]: f[f.field].slice(0, -1) });
      else if (input && !key.ctrl && !key.meta) set({ ...f, [f.field]: f[f.field] + input });
      return true;
    }
    if (key.escape && error) { setError(null); return true; }
    const action = actionForKey(input, availableActions(selected, column));
    if (!action) return false;
    start(action);
    return true;
  };

  const help = mode.kind === "idle" ? helpBar(availableActions(selected, column), moving) : HELP[mode.kind];
  const accent = color ? "cyan" : undefined;
  const overlay = mode.kind === "idle" ? null : (
    <Box flexDirection="column" borderStyle="round" borderColor={color ? (mode.kind === "confirm" ? "red" : "cyan") : undefined} paddingX={1}>
      {mode.kind === "confirm" && <Text><Text bold>{ACTIONS[mode.action].label}</Text> · {mode.message} <Text dimColor>[y/N]</Text></Text>}
      {mode.kind === "launch" && <>
        <Text bold>{ACTIONS[mode.action].label} #{mode.task.id}</Text>
        <Text>agent: <Text color={accent}>{mode.choice.agent}</Text>  model: <Text color={accent}>{mode.choice.model || "default"}</Text></Text>
        <Text dimColor>{launchLabel(mode.choice)}{mode.choice.agent === "codex" && !codexModels.length ? " · no Codex models listed" : ""}</Text>
      </>}
      {mode.kind === "create" && <CreateFormView form={mode.form} projects={projects} accent={accent} />}
      {busy && <Text dimColor>working…</Text>}
    </Box>
  );
  const body = mode.kind === "idle" ? 0 : mode.kind === "confirm" ? 1 : mode.kind === "launch" ? 3 : 3 + descriptionLines(mode.form).length;
  const overlayHeight = mode.kind === "idle" ? 0 : body + 2 + (busy ? 1 : 0);

  return { active: mode.kind !== "idle", overlayHeight, busy, error, help, overlay, onInput };
}

const descriptionLines = (f: CreateForm) => (f.description || f.field === "description" ? f.description.split("\n") : [""]);

function CreateFormView({ form: f, projects, accent }: { form: CreateForm; projects: Project[]; accent: string | undefined }) {
  const project = projects.find((p) => p.id === f.project);
  const caret = (field: CreateForm["field"]) => (f.field === field ? "▏" : "");
  const lines = descriptionLines(f);
  return (
    <>
      <Text bold>{f.parent_id ? `New subtask of #${f.parent_id}` : "New task"}{project ? ` in ${project.name}` : ""}</Text>
      <Text><Text dimColor>title: </Text><Text color={f.field === "title" ? accent : undefined}>{f.title}{caret("title")}</Text></Text>
      {lines.map((line, i) =>
        <Text key={i}><Text dimColor>{i === 0 ? "desc:  " : "       "}</Text><Text color={f.field === "description" ? accent : undefined}>{line}{i === lines.length - 1 ? caret("description") : ""}</Text></Text>)}
      <Text dimColor>{f.ready ? "→ Todo (agent picks it up when a slot is free)" : "→ Backlog"}</Text>
    </>
  );
}
