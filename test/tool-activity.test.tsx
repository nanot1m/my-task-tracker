// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { describeTools, splitToolText, ToolActivity } from "../web/src/ToolActivity";

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

async function render(ui: React.ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(ui));
  return { host, rerender: (next: React.ReactElement) => act(async () => root.render(next)), unmount: () => act(() => root.unmount()) };
}

test("a tool event with empty text still renders a labelled line", async () => {
  const { host, unmount } = await render(<ToolActivity calls={[splitToolText("")]} live />);
  await act(async () => host.querySelector<HTMLButtonElement>(".tool-summary")!.click());
  const lines = [...host.querySelectorAll(".tool-calls li")];
  expect(lines).toHaveLength(1);
  expect(lines[0]!.querySelector(".tool-name")!.textContent).toBe("tool");
  expect(lines[0]!.textContent!.trim()).not.toBe("");
  await unmount();
});

test("tool calls fold into one live summary and collapse to a count once the turn ends", async () => {
  const calls = [{ name: "create_task", detail: "a1: One" }, { name: "create_task", detail: "a2: Two" }, { name: "set_dependencies" }];
  const { host, rerender, unmount } = await render(<ToolActivity calls={calls} live />);
  const summary = () => host.querySelector(".tool-summary-text")!.textContent;
  expect(summary()).toBe("Working… · created 2 tasks · set dependencies");
  expect(host.querySelector(".tool-summary .spin")).toBeTruthy();
  await act(async () => host.querySelector<HTMLButtonElement>(".tool-summary")!.click());
  const lines = [...host.querySelectorAll(".tool-calls li")];
  expect(lines.map((l) => l.className)).toEqual(["done", "done", "running"]);
  expect(lines[0]!.querySelector(".tool-detail")!.textContent).toBe("a1: One");
  await rerender(<ToolActivity calls={calls} live={false} />);
  expect(summary()).toBe("Used 3 tools");
  expect(host.querySelector(".tool-calls")).toBeNull();
  await unmount();
});

test("summaries and task-log lines are described by tool name", () => {
  expect(describeTools([{ name: "" }, { name: "" }])).toEqual(["tool ×2"]);
  expect(describeTools([{ name: "post_update" }, { name: "Bash" }])).toEqual(["posted update", "Bash"]);
  expect(splitToolText("Bash ls -la")).toEqual({ name: "Bash", detail: "ls -la" });
});
