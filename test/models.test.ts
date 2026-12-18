// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot } from "react-dom/client";

it("keeps saved planner and Run models independent in one combined agent/model dropdown", async () => {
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
  const picker = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const listbox = async (label: string) => {
    picker(label).click();
    return vi.waitFor(() => {
      const list = document.querySelector<HTMLElement>(`[role=listbox][aria-label="${label}"]`);
      expect(list).not.toBeNull();
      return list!;
    });
  };
  const choose = async (label: string, value: string) => {
    (await listbox(label)).querySelector<HTMLButtonElement>(`[data-value="${value}"]`)!.click();
  };
  const options = async (label: string) => {
    const values = [...(await listbox(label)).querySelectorAll<HTMLElement>("[role=option]")].map(o => o.dataset.value);
    picker(label).click();
    return values;
  };
  try {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const { App } = await import("../web/src/App");
    root.render(createElement(App));
    await vi.waitFor(() => {
      expect(picker("Planner agent and model").textContent).toContain("Codex · saved-chat");
      expect(picker("Agent and model").textContent).toContain("Codex · saved-run");
    });
    const toolbar = document.querySelector(".toolbar")!;
    expect(toolbar.textContent).toContain("Hide empty columns");
    expect(toolbar.querySelector('.hide-empty input[type="checkbox"]')).not.toBeNull();
    expect(toolbar.querySelector('.model-picker, [aria-label*="model" i]')).toBeNull();
    expect(toolbar.textContent).not.toContain("Codex model");
    expect(await options("Agent and model")).toEqual(["claude|", "claude|claude-opus-5-5", "claude|claude-sonnet-5-5", "claude|claude-haiku-5-5", "codex|", "codex|saved-run", "codex|new-run", "codex|new-chat"]);
    await choose("Planner agent and model", "codex|new-chat");
    await vi.waitFor(() => expect(picker("Planner agent and model").textContent).toContain("Codex · new-chat"));
    expect(picker("Agent and model").textContent).toContain("Codex · saved-run");
    const run = picker("Agent and model");
    await choose("Agent and model", "codex|new-run");
    await vi.waitFor(() => expect(localStorage.getItem("tt.model.p.codex")).toBe("new-run"));
    root.render(createElement(App, { key: "reload" }));
    await vi.waitFor(() => {
      expect(picker("Agent and model")).not.toBe(run);
      expect(picker("Agent and model").textContent).toContain("Codex · new-run");
      expect(picker("Planner agent and model").textContent).toContain("Codex · new-chat");
    });
    await choose("Planner agent and model", "claude|");
    await vi.waitFor(() => expect(planner).toEqual({ agent: "claude", model: "", access: undefined }));
    await vi.waitFor(() => expect(picker("Planner agent and model").textContent).toContain("Claude · default"));
    await choose("Agent and model", "claude|claude-opus-5-5");
    await vi.waitFor(() => expect(picker("Agent and model").textContent).toContain("Claude · opus"));
    expect(document.querySelector('button[title^="Run with"]')!.getAttribute("title")).toBe("Run with Claude Code · claude-opus-5-5");
    await choose("Agent and model", "codex|new-run");
    await vi.waitFor(() => expect(picker("Agent and model").textContent).toContain("Codex · new-run"));
    document.querySelector<HTMLButtonElement>('button[title^="Run with"]')!.click();
    const launch = request.mock.calls.find(([url]) => url === "/api/tasks/t/launch");
    expect(JSON.parse(String(launch?.[1]?.body))).toEqual({ agent: "codex", model: "new-run" });
  } finally {
    root.unmount();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});
