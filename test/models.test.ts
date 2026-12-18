// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot } from "react-dom/client";

it("keeps saved planner and Run models independent across separate agent and model dropdowns", async () => {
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
  const picker = (label: string) => document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  try {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const { App } = await import("../web/src/App");
    root.render(createElement(App));
    await vi.waitFor(() => {
      expect(picker("Planner agent").value).toBe("codex");
      expect(picker("Planner model").value).toBe("saved-chat");
      expect(picker("Agent").value).toBe("codex");
      expect(picker("Model").value).toBe("saved-run");
    });
    const toolbar = document.querySelector(".toolbar")!;
    expect(toolbar.textContent).toContain("Hide empty columns");
    expect(toolbar.querySelector('.hide-empty input[type="checkbox"]')).not.toBeNull();
    expect(toolbar.querySelector('.model-picker, [aria-label*="model" i]')).toBeNull();
    expect(toolbar.textContent).not.toContain("Codex model");
    const chat = picker("Planner model");
    chat.value = "new-chat";
    chat.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(chat.value).toBe("new-chat"));
    const run = picker("Model");
    expect(run.value).toBe("saved-run");
    run.value = "new-run";
    run.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(localStorage.getItem("tt.model.p.codex")).toBe("new-run"));
    root.render(createElement(App, { key: "reload" }));
    await vi.waitFor(() => {
      expect(picker("Model")).not.toBe(run);
      expect(picker("Agent").value).toBe("codex");
      expect(picker("Model").value).toBe("new-run");
      expect(picker("Planner model").value).toBe("new-chat");
    });
    const plannerAgent = picker("Planner agent");
    plannerAgent.value = "claude";
    plannerAgent.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(planner).toEqual({ agent: "claude", model: "", access: undefined }));
    const runAgent = picker("Agent");
    runAgent.value = "claude";
    runAgent.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => {
      expect(picker("Agent").value).toBe("claude");
      expect(picker("Model").value).toBe("");
      expect([...picker("Model").options].map(o => o.value)).toEqual(["", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]);
    });
    runAgent.value = "codex";
    runAgent.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(picker("Model").value).toBe(""));
    picker("Model").value = "new-run";
    picker("Model").dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(picker("Model").value).toBe("new-run"));
    document.querySelector<HTMLButtonElement>('button[title^="Run with"]')!.click();
    const launch = request.mock.calls.find(([url]) => url === "/api/tasks/t/launch");
    expect(JSON.parse(String(launch?.[1]?.body))).toEqual({ agent: "codex", model: "new-run" });
  } finally {
    root.unmount();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});
