import type { Agent, Session, Task } from "../store.js";

export interface SessionConfig {
  worktreeDir: string;
  fallbackCwd: string;
  dbPath: string;
  maxSessions: number;
  maxPerGoal: number;
  maxResolvers?: number;
  claudeBin: string;
  extraArgs: string[];
  codexBin: string;
  codexArgs: string[];
  codexModel?: string | null;
}

export type FollowUp = { text: string; human: boolean };
export type PendingMessage = FollowUp & { id: string; eventId: number | null };

export interface StepOptions { prompt: string; actor: string; skills?: string[] }
export interface LaunchOptions { onResolved?: () => void; parent?: string | null; agent?: Agent; model?: string; step?: StepOptions }

// A task with a workflow starts a run instead of a session; the first step may not need one, so the task comes back.
export type Launched = Session | Task;
export const isSession = (x: Launched): x is Session => "task_id" in x;

export interface Launcher {
  launch(taskId: string, opts?: LaunchOptions): Launched;
  resume(task: Task, messages: FollowUp[]): Session;
}

export interface CapCheck {
  checkCaps(taskId: string, resolving: boolean): void;
}

export interface SlotPolicy {
  hasSlot(taskId: string, active?: Session[], chat?: boolean): boolean;
  slotReason(taskId: string, active?: Session[], chat?: boolean): string | null;
}

export const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/;
