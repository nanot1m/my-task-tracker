// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

const listing = {
  path: "/Users/me/dev", parent: "/Users/me", git: false, registered: false,
  crumbs: [{ name: "/", path: "/" }, { name: "Users", path: "/Users" }, { name: "me", path: "/Users/me" }, { name: "dev", path: "/Users/me/dev" }],
  entries: [
    { name: "added", path: "/Users/me/dev/added", git: true, hidden: false, registered: true },
    { name: "plain", path: "/Users/me/dev/plain", git: false, hidden: false, registered: false },
    { name: "repo", path: "/Users/me/dev/repo", git: true, hidden: false, registered: false },
  ],
  shortcuts: [
    { name: "Home", path: "/Users/me", kind: "home" }, { name: "Desktop", path: "/Users/me/Desktop", kind: "folder" },
    { name: "dev", path: "/Users/me/dev", kind: "folder" }, { name: "work", path: "/Users/me/work", kind: "recent" }, { name: "Backup", path: "/Volumes/Backup", kind: "volume" },
  ],
};

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });

async function mount(theme: "light" | "dark") {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  const calls: string[] = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    calls.push(url);
    if (url.startsWith("/api/folders")) {
      const path = new URL(url, "http://x").searchParams.get("path") ?? "/Users/me";
      return Promise.resolve(new Response(JSON.stringify({ ...listing, path })));
    }
    if (url === "/api/projects/init") return Promise.resolve(new Response(JSON.stringify({ path: JSON.parse(String(init?.body)).path, git: true })));
    return new Promise<Response>(() => {});
  });
  document.documentElement.dataset.theme = theme;
  const { FolderPicker } = await import("../web/src/FolderPicker");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const onPick = vi.fn();
  await act(async () => root.render(<FolderPicker initial="/Users/me/dev" onPick={onPick} onClose={() => {}} />));
  await settle();
  const dialog = host.querySelector<HTMLDialogElement>("dialog")!;
  const key = (key: string, target: Element = dialog) => act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
  const choose = () => [...dialog.querySelectorAll<HTMLButtonElement>("footer button")].find((b) => b.textContent === "Choose")!;
  return { host, root, dialog, onPick, key, choose, calls, selected: () => dialog.querySelector(".folder-selected code")!.textContent };
}

afterEach(() => { document.body.innerHTML = ""; vi.unstubAllGlobals(); });

test.each(["light", "dark"] as const)("folder picker renders compact rows with badges (%s)", async (theme) => {
  const { host, dialog } = await mount(theme);
  expect(document.documentElement.dataset.theme).toBe(theme);
  expect(dialog.querySelectorAll(".folder-entry")).toHaveLength(3);
  expect([...dialog.querySelectorAll(".folder-shortcuts button span")].map((s) => s.textContent)).toEqual(["Home", "Desktop", "dev", "work", "Backup"]);
  expect(dialog.querySelector(".folder-shortcuts .on")!.textContent).toBe("dev");
  expect(dialog.querySelector('.folder-tools [aria-label="Show hidden folders"]')!.textContent).toBe("");
  expect(host.innerHTML).toMatchSnapshot();
});

test("keyboard navigation selects rows, Enter opens, Backspace goes up, Choose is gated on git state", async () => {
  const { dialog, onPick, key, choose, calls, selected } = await mount("light");
  expect(selected()).toBe("/Users/me/dev");
  expect(choose().disabled).toBe(true);
  expect(dialog.querySelector(".folder-selected small")!.textContent).toBe("Not a git repository");
  await key("ArrowDown");
  expect(dialog.querySelector(".folder-entry.on .name")!.textContent).toBe("added");
  expect(dialog.querySelector(".folder-selected small")!.textContent).toBe("Already added as a project");
  expect(choose().disabled).toBe(true);
  await key("ArrowDown"); await key("ArrowDown");
  expect(selected()).toBe("/Users/me/dev/repo");
  expect(choose().disabled).toBe(false);
  await act(async () => { choose().click(); });
  expect(onPick).toHaveBeenCalledWith("/Users/me/dev/repo");
  await key("Enter");
  await settle();
  expect(calls.at(-1)).toContain(encodeURIComponent("/Users/me/dev/repo"));
  await key("Backspace", dialog.querySelector("input")!);
  await settle();
  expect(calls.at(-1)).toContain(encodeURIComponent("/Users/me"));
});

test("plain folders offer git init before choosing", async () => {
  const { dialog, onPick, key } = await mount("light");
  await key("ArrowDown"); await key("ArrowDown");
  const init = [...dialog.querySelectorAll<HTMLButtonElement>("footer button")].find((b) => b.textContent === "Init git & choose")!;
  await act(async () => { init.click(); });
  await settle();
  expect(onPick).toHaveBeenCalledWith("/Users/me/dev/plain");
});

test("project form keeps the path input and Browse in one wrapping row", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", () => new Promise<Response>(() => {}));
  const { PathField } = await import("../web/src/PathField");
  const host = document.createElement("div");
  host.style.width = "180px";
  document.body.appendChild(host);
  await act(async () => createRoot(host).render(<PathField value="" onChange={() => {}} info={null} setInfo={() => {}} />));
  const row = host.querySelector(".path-field .row")!;
  expect(row.children).toHaveLength(2);
  expect(row.querySelector("input")).toBeTruthy();
  expect(row.querySelector("button")!.textContent).toContain("Browse");
  const css = readFileSync(join(process.cwd(), "web/src/FolderPicker.css"), "utf8");
  expect(css).toMatch(/\.path-field \.row \{[^}]*flex-wrap: wrap/);
  expect(css).toMatch(/\.path-field \.row input \{[^}]*min-width: 0/);
  expect(css).toMatch(/\.path-field \.row button \{[^}]*flex: 0 0 auto/);
});
