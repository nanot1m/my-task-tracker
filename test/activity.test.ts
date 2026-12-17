import { expect, test } from "vitest";
import { activity, needsAttention } from "../web/src/activity";
import type { Task } from "../web/src/App";

const now = Date.parse("2026-12-18T12:00Z");
const task = (fields: object) => ({ status: "in_progress", artifacts: [], ...fields } as Task);
const session = { status: "exited", exit_code: 0, ended_at: new Date(now).toISOString() };

test("only successful runs inside the rolling day count as completed", () => {
  expect(activity(task({ session }), now + 86399999)).toBe("Completed");
  expect(activity(task({ session }), now + 86400000)).toBeNull();
  expect(activity(task({ session: { ...session, exit_code: 1 } }), now)).toBe("Failed");
});

test("pending input takes precedence over a live session", () => {
  const running = task({ session: { status: "running" } });
  expect(activity(running, now)).toBe("Running");
  expect(needsAttention(running)).toBe(false);
  expect(activity({ ...running, question: "Proceed?" }, now)).toBe("Awaiting input");
});

test.each([
  { status: "blocked" }, { status: "in_review" }, { poll: { status: "open" } },
  { session: { status: "paused" } }, { session: { ...session, exit_code: 2 } },
  { merge: { outcome: "failed" } },
  { artifacts: [{ pr: { state: "open", checks: { state: "failing" } } }] },
])("attention includes %j until closed", fields => {
  expect(needsAttention(task(fields))).toBe(true);
  expect(needsAttention(task({ ...fields, status: "done" }))).toBe(false);
});
