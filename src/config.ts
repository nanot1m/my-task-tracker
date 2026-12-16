import { homedir, userInfo } from "node:os";
import { join } from "node:path";

export const defaultDbPath = () => process.env.TT_DB ?? join(homedir(), ".my-task-tracker", "tasks.db");

export const defaultActor = () => process.env.TT_ACTOR ?? `human:${userInfo().username}`;
