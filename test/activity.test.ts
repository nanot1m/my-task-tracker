import { expect, test } from "vitest";
import { activity, elapsed, needsAttention, outcome, since } from "../web/src/activity";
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

const ended = { status: "exited", started_at: "2026-12-18T11:00:00Z", ended_at: "2026-12-18T11:02:30Z" } as const;

test.each([
  [{ ...ended, exit_code: 0, exit_reason: "completed" }, "Completed", "muted"],
  [{ ...ended, exit_code: 2, exit_reason: "failed" }, "Failed (exit 2)", "danger"],
  [{ ...ended, exit_code: 1, exit_reason: "startup_failed" }, "Failed to start (exit 1)", "danger"],
  [{ ...ended, exit_code: null, exit_reason: "stopped" }, "Stopped by user", "muted"],
  [{ ...ended, exit_code: null, exit_reason: "killed" }, "Killed by signal", "warn"],
  [{ ...ended, exit_code: null, exit_reason: "lost" }, "Lost while server was down", "warn"],
  [{ ...ended, exit_code: null, exit_reason: null }, "Ended · reason not recorded", "muted"],
  [{ ...ended, exit_code: 0, exit_reason: null }, "Completed", "muted"],
  [{ ...ended, exit_code: 1, exit_reason: undefined }, "Failed (exit 1)", "danger"],
  [{ ...ended, status: "running", exit_code: null, ended_at: null }, "Running", "ok"],
  [{ ...ended, status: "paused", exit_code: null, ended_at: null }, "Paused", "warn"],
])("outcome of %j", (s, text, tone) => {
  expect(outcome(s)).toEqual({ text, tone });
});

test("elapsed uses the end time once a session is over and the clock while it runs", () => {
  expect(elapsed({ ...ended, exit_code: 0 }, now)).toBe("2m 30s");
  expect(elapsed({ ...ended, status: "running", exit_code: null, ended_at: null }, Date.parse("2026-12-18T12:05:00Z"))).toBe("1h 5m");
  expect(since("2026-12-18T11:59:48Z", now)).toBe("12s ago");
});
