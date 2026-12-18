import { Store, StoreError, type Task } from "../store.js";
import { MODEL_ID } from "./types.js";

export const assertModel = (model: unknown) => {
  if (model !== undefined && (typeof model !== "string" || !MODEL_ID.test(model))) throw new StoreError("invalid model id");
};

export const assertLaunchable = (store: Store, taskId: string, resolving: boolean): Task => {
  const task = store.get(taskId);
  if ((!resolving && task.status === "done") || task.status === "cancelled") throw new StoreError(`task ${taskId} is ${task.status}`);
  if (task.assignee && !task.assignee.startsWith("agent:")) throw new StoreError(`task ${taskId} is assigned to ${task.assignee}`);
  return task;
};
