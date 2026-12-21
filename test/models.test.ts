// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot } from "react-dom/client";

it("keeps saved planner and Run models independent behind compact agent/model buttons", async () => {
  localStorage.setItem("tt.project", "p");
  localStorage.setItem("tt.agent.p", "codex");
  localStorage.setItem("tt.model.p.codex", "saved-run");
  HTMLElement.prototype.scrollTo = vi.fn();
  vi.stubGlobal("EventSource", class {
    onmessage?: (event: { data: string }) => void;
    constructor(url: string) {
      const task = { id: "t", title: "Test", project_id: "p", status: "todo", session: null, updated_at: "2026-01-01", artifacts: [], description: "" };
      if (url === "/api/stream") queueMicrotask(() => this.onmessage?.({ data: JSON.stringify([task]) }));
    }
    close() {}
  });
  let planner = { agent: "codex", model: "saved-chat" };
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/projects") return Response.json([{ id: "p", name: "Project", path: "/p", codex_model: "project-default" }]);
    if (url === "/api/projects/p/chat/planner") {
      if (init?.method === "PUT") planner = JSON.parse(String(init.body));
      return Response.json({ ...planner, busy: false });
    }
    if (url === "/api/codex-models") return Response.json(["new-run", "new-chat"]);
    return Response.json([]);
  });
  vi.stubGlobal("fetch", request);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const trigger = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const picker = (label: string) => document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  const openPanel = async (label: string) => {
    if (!trigger(label).getAttribute("aria-expanded")?.includes("true")) trigger(label).click();
    await vi.waitFor(() => expect(document.querySelector(`[role=dialog][aria-label="${label}"]`)).not.toBeNull());
  };
  const set = (label: string, value: string) => {
    picker(label).value = value;
    picker(label).dispatchEvent(new Event("change", { bubbles: true }));
  };
  try {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const { App } = await import("../web/src/App");
    root.render(createElement(App));
    await vi.waitFor(() => {
      expect(trigger("Planner agent and model").textContent).toContain("Codex · saved-chat");
      expect(trigger("Agent and model").textContent).toContain("Codex · saved-run");
    });
    expect(document.querySelector("select[aria-label=Agent], select[aria-label=Model]")).toBeNull();
    expect(document.querySelector(".launch small")).toBeNull();
    const toolbar = document.querySelector(".toolbar")!;
    expect(toolbar.querySelectorAll(".toolbar-row").length).toBe(1);
    expect(toolbar.querySelector('select[aria-label="Filter by status"], .hide-empty')).toBeNull();
    expect(toolbar.querySelector('.model-picker, [aria-label*="model" i]')).toBeNull();
    expect(toolbar.textContent).not.toContain("Codex model");
    trigger("View").click();
    await vi.waitFor(() => expect(document.querySelector('.menu-panel[aria-label="View"]')).not.toBeNull());
    const view = document.querySelector('.menu-panel[aria-label="View"]')!;
    expect(view.textContent).toContain("Hide empty columns");
    expect(view.querySelector('.hide-empty input[type="checkbox"]')).not.toBeNull();
    expect([...view.querySelectorAll("button")].map(b => b.textContent)).toEqual(["Collapse all", "Reset view", "Open folderno editor CLI on PATH", "Reveal in file manager", "Copy path", "Clean upworktrees and branches"]);
    trigger("View").click();
    await vi.waitFor(() => expect(document.querySelector('.menu-panel[aria-label="View"]')).toBeNull());
    await openPanel("Planner agent and model");
    expect(picker("Planner agent").value).toBe("codex");
    expect(picker("Planner model").value).toBe("saved-chat");
    set("Planner model", "new-chat");
    await vi.waitFor(() => expect(trigger("Planner agent and model").textContent).toContain("Codex · new-chat"));
    await openPanel("Agent and model");
    expect(picker("Agent").value).toBe("codex");
    expect(picker("Model").value).toBe("saved-run");
    set("Model", "new-run");
    await vi.waitFor(() => expect(trigger("Agent and model").textContent).toContain("Codex · new-run"));
    const picked = request.mock.calls.find(([url]) => url === "/api/tasks/t/agent-model");
    expect(JSON.parse(String(picked?.[1]?.body))).toEqual({ agent: "codex", model: "new-run", subtasks: false });
    expect(localStorage.getItem("tt.model.p.codex")).toBe("saved-run");
    const run = trigger("Agent and model");
    root.render(createElement(App, { key: "reload" }));
    await vi.waitFor(() => {
      expect(trigger("Agent and model")).not.toBe(run);
      expect(trigger("Agent and model").textContent).toContain("Codex · new-run");
      expect(trigger("Planner agent and model").textContent).toContain("Codex · new-chat");
    });
    await openPanel("Planner agent and model");
    set("Planner agent", "claude");
    await vi.waitFor(() => expect(planner).toEqual({ agent: "claude", model: "", access: undefined }));
    await vi.waitFor(() => expect(trigger("Planner agent and model").textContent).toContain("Claude · default"));
    await openPanel("Agent and model");
    set("Agent", "claude");
    await vi.waitFor(() => {
      expect(picker("Agent").value).toBe("claude");
      expect(picker("Model").value).toBe("");
      expect([...picker("Model").options].map(o => o.value)).toEqual(["", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]);
    });
    set("Model", "claude-opus-5-5");
    await vi.waitFor(() => expect(trigger("Agent and model").textContent).toContain("Claude · opus"));
    set("Agent", "codex");
    await vi.waitFor(() => expect(picker("Model").value).toBe(""));
    set("Model", "new-run");
    await vi.waitFor(() => expect(trigger("Agent and model").textContent).toContain("Codex · new-run"));
    document.querySelector<HTMLButtonElement>('button[title^="Run with"]')!.click();
    const launch = request.mock.calls.find(([url]) => url === "/api/tasks/t/launch");
    expect(JSON.parse(String(launch?.[1]?.body))).toEqual({ agent: "codex", model: "new-run" });
  } finally {
    root.unmount();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});
