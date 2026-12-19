// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { BoardAccessPicker } from "../web/src/BoardAccessPicker";

it("picks a board access mode from a compact chip with descriptions and keyboard support", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const onChange = vi.fn();
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const chip = () => document.querySelector<HTMLButtonElement>('button[aria-label="Board access"]')!;
  const items = () => Array.from(document.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]"));
  const key = (el: Element, key: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  try {
    await act(async () => root.render(createElement(BoardAccessPicker, { value: "plan", onChange })));
    expect(chip().textContent).toContain("Plan tasks");

    await act(async () => { chip().click(); });
    expect(chip().getAttribute("aria-expanded")).toBe("true");
    expect(items().map(i => i.getAttribute("aria-checked"))).toEqual(["false", "false", "true", "false", "false"]);
    expect(items()[2]!.textContent).toContain("Can create tasks, post updates and edit canvases.");
    expect(items()[3]!.textContent).toContain("Manage board & agents");
    expect(items()[4]!.textContent).toContain("Manage board, agents & shell");
    expect(document.activeElement).toBe(items()[2]);

    await act(async () => { key(items()[2]!, "ArrowDown"); });
    expect(document.activeElement).toBe(items()[3]);
    await act(async () => { items()[3]!.click(); });
    expect(onChange).toHaveBeenCalledWith("manage");
    expect(document.querySelector("[role=menu]")).toBeNull();
    expect(document.activeElement).toBe(chip());

    await act(async () => { chip().click(); });
    await act(async () => { key(items()[0]!, "Escape"); });
    expect(document.querySelector("[role=menu]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});
