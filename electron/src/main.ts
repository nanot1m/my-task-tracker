import { app, BrowserWindow, dialog, ipcMain, Menu, screen, shell, utilityProcess, type MenuItemConstructorOptions, type UtilityProcess } from "electron";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { setupUpdater } from "./updater.js";

const DEV = process.env.TT_DEV === "1";
const SMOKE = process.env.TT_SMOKE === "1";
const repoRoot = join(__dirname, "..", "..");
// server/dist is asarUnpack'ed so agents can spawn dist/mcp.js as a plain file.
const serverRoot = app.isPackaged ? join(__dirname, "..", "server").replace("app.asar", "app.asar.unpacked") : repoRoot;
const dataDir = join(homedir(), ".my-task-tracker");
const stateFile = process.env.TT_DESKTOP_STATE ?? join(dataDir, "desktop.json");
const windowFile = () => join(app.getPath("userData"), "window.json");

let server: UtilityProcess | null = null;
let win: BrowserWindow | null = null;
let port = 0;
let quitting = false;
let checkForUpdates: () => Promise<void> = async () => {};

const freePort = () => new Promise<number>((resolve, reject) => {
  const probe = createServer();
  probe.once("error", reject);
  probe.listen(0, "127.0.0.1", () => {
    const address = probe.address();
    probe.close(() => typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port")));
  });
});

const startServer = async () => {
  port = await freePort();
  const db = process.env.TT_DB ?? join(app.getPath("userData"), "tasks.db");
  const entry = DEV ? join(repoRoot, "src", "server.ts") : join(serverRoot, "dist", "server.js");
  if (!existsSync(entry)) throw new Error(`server entry missing: ${entry}. Run: npm run build && npm run build:web`);
  // utilityProcess ignores execArgv loaders, but honors NODE_OPTIONS.
  const loader = DEV ? `--import ${pathToFileURL(join(repoRoot, "node_modules", "tsx", "dist", "loader.mjs")).href}` : "";
  const env = { ...process.env, PORT: String(port), TT_DB: db, TT_DEV: DEV ? "1" : "", NODE_OPTIONS: [process.env.NODE_OPTIONS, loader].filter(Boolean).join(" ") };
  server = utilityProcess.fork(entry, [], { env, cwd: serverRoot, stdio: "pipe", serviceName: "tt-server" });
  server.stdout?.on("data", (d: Buffer) => process.stdout.write(d));
  server.stderr?.on("data", (d: Buffer) => process.stderr.write(d));
  server.on("exit", (code) => { server = null; if (code !== 0 && !quitting) { console.error(`server exited with ${code}`); app.exit(1); } });
  await waitReady(`http://127.0.0.1:${port}/api/board`);
  mkdirSync(dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ pid: process.pid, port, db }));
};

const waitReady = async (url: string, timeoutMs = 30_000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!server) throw new Error("server exited before becoming ready");
    try { if ((await fetch(url)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server did not answer at ${url} within ${timeoutMs}ms`);
};

const stopServer = () => {
  if (!server) return;
  server.kill();
  server = null;
  try { if (JSON.parse(readFileSync(stateFile, "utf8")).pid === process.pid) rmSync(stateFile); } catch {}
};

interface WindowState { x?: number; y?: number; width: number; height: number }
const loadWindowState = (): WindowState => {
  const fallback = { width: 1280, height: 860 };
  try {
    const s = JSON.parse(readFileSync(windowFile(), "utf8")) as WindowState;
    if (typeof s.width !== "number" || typeof s.height !== "number") return fallback;
    if (typeof s.x === "number" && typeof s.y === "number") {
      const area = screen.getDisplayMatching({ x: s.x, y: s.y, width: s.width, height: s.height }).workArea;
      const visible = s.x < area.x + area.width && s.x + s.width > area.x && s.y < area.y + area.height && s.y + s.height > area.y;
      if (!visible) return { width: s.width, height: s.height };
    }
    return s;
  } catch { return fallback; }
};
const saveWindowState = () => {
  if (!win || win.isMinimized() || win.isFullScreen()) return;
  const bounds = win.getNormalBounds();
  try { writeFileSync(windowFile(), JSON.stringify(bounds)); } catch {}
};

const createWindow = () => {
  win = new BrowserWindow({
    ...loadWindowState(),
    minWidth: 720,
    minHeight: 480,
    show: false,
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    webPreferences: { preload: join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  const origin = `http://127.0.0.1:${port}`;
  win.webContents.setWindowOpenHandler(({ url }) => { void shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(origin)) { e.preventDefault(); void shell.openExternal(url); } });
  win.once("ready-to-show", () => win?.show());
  let timer: NodeJS.Timeout | undefined;
  const debounced = () => { clearTimeout(timer); timer = setTimeout(saveWindowState, 300); };
  win.on("resize", debounced);
  win.on("move", debounced);
  win.on("close", saveWindowState);
  win.on("closed", () => { win = null; });
  void win.loadURL(`${origin}/`);
};

const send = (channel: string, ...args: unknown[]) => win?.webContents.send(channel, ...args);

// my-task-tracker://jira/callback?code=…&state=… is forwarded to the server, whose result page opens in the browser.
const PROTOCOL = "my-task-tracker";
const handleDeepLink = (raw: string) => {
  let url: URL;
  try { url = new URL(raw); } catch { return; }
  if (url.protocol !== `${PROTOCOL}:` || !port) return;
  if (url.host === "jira" && url.pathname === "/callback") void shell.openExternal(`http://127.0.0.1:${port}/api/jira/callback${url.search}`);
};
const registerProtocol = () => {
  if (!app.isPackaged) return;
  app.setAsDefaultProtocolClient(PROTOCOL);
  app.on("open-url", (e, url) => { e.preventDefault(); handleDeepLink(url); });
  app.on("second-instance", (_e, argv) => { argv.filter((a) => a.startsWith(`${PROTOCOL}://`)).forEach(handleDeepLink); win?.focus(); });
};
const buildMenu = () => {
  const mac = process.platform === "darwin";
  const checkItem: MenuItemConstructorOptions = { label: "Check for Updates…", click: () => void checkForUpdates() };
  const template: MenuItemConstructorOptions[] = [
    ...(mac ? [{
      role: "appMenu",
      submenu: [{ role: "about" }, checkItem, { type: "separator" }, { role: "services" }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }],
    } as MenuItemConstructorOptions] : []),
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { label: "Board", accelerator: "CmdOrCtrl+1", click: () => send("desktop:navigate", "board") },
        { label: "Agents", accelerator: "CmdOrCtrl+2", click: () => send("desktop:navigate", "agents") },
        { label: "Git", accelerator: "CmdOrCtrl+3", click: () => send("desktop:navigate", "git") },
        { label: "Canvas", accelerator: "CmdOrCtrl+4", click: () => send("desktop:navigate", "canvas") },
        { type: "separator" },
        { label: "Reload", accelerator: "CmdOrCtrl+R", click: () => win?.webContents.reload() },
        { label: "Toggle Dark Mode", accelerator: "CmdOrCtrl+Shift+D", click: () => send("desktop:toggle-theme") },
        { type: "separator" },
        { role: "toggleDevTools" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    ...(mac ? [] : [{ role: "help", submenu: [checkItem] } as MenuItemConstructorOptions]),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
};

ipcMain.handle("desktop:pick-folder", async (_e, defaultPath: unknown) => {
  if (!win) return null;
  const r = await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory"], ...(typeof defaultPath === "string" && defaultPath ? { defaultPath } : {}) });
  return r.canceled ? null : r.filePaths[0] ?? null;
});

ipcMain.handle("desktop:open-path", (_e, path: unknown) => (typeof path === "string" ? shell.openPath(path) : Promise.resolve("invalid path")));
ipcMain.handle("desktop:reveal-path", (_e, path: unknown) => { if (typeof path === "string") shell.showItemInFolder(path); });

ipcMain.on("desktop:badge", (_e, count: unknown) => {
  app.setBadgeCount(typeof count === "number" && count > 0 ? Math.floor(count) : 0);
});

const smoke = async () => {
  if (!win) throw new Error("no window");
  await new Promise<void>((resolve, reject) => {
    win!.webContents.once("did-finish-load", () => resolve());
    win!.webContents.once("did-fail-load", (_e, code, desc) => reject(new Error(`load failed: ${code} ${desc}`)));
  });
  const mounted = await win.webContents.executeJavaScript("document.querySelector('#root')?.childElementCount > 0 && document.title");
  if (!mounted) throw new Error("web UI did not mount");
  const board = await fetch(`http://127.0.0.1:${port}/api/board`);
  if (!board.ok) throw new Error(`api returned ${board.status}`);
  const tasks = await board.json();
  if (!Array.isArray(tasks)) throw new Error("api did not return a task list");
  console.log(`smoke ok: window loaded "${mounted}", /api/board answered with ${tasks.length} tasks on port ${port}`);
  const tools = await (await fetch(`http://127.0.0.1:${port}/api/tools`)).json() as { tools: { name: string; path: string | null }[]; path: string };
  console.log(`smoke tools: ${tools.tools.map((t) => `${t.name}=${t.path ?? "missing"}`).join(" ")}\nsmoke PATH: ${tools.path}`);
  if (process.env.TT_SMOKE_LAUNCH) await smokeLaunch(process.env.TT_SMOKE_LAUNCH);
};

// Launches a real agent on a throwaway task in the given repo and fails if the session log reports a missing tool.
const smokeLaunch = async (repo: string) => {
  const base = `http://127.0.0.1:${port}`;
  const post = async (path: string, body: unknown) => {
    const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`${path} returned ${r.status}: ${await r.text()}`);
    return r.json() as Promise<Record<string, unknown>>;
  };
  const project = await post("/api/projects", { name: `smoke-${Date.now()}`, path: repo });
  const task = await post("/api/tasks", { title: "Smoke test", description: "Reply with one line, call post_update, then set_status done. Do not edit files.", project: project.id, status: "backlog" });
  await post(`/api/tasks/${task.id}/launch`, { agent: "claude" });
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000));
    const activity = await (await fetch(`${base}/api/tasks/${task.id}/activity`)).json() as { runs: { id: string; status: string }[] };
    const run = activity.runs[0];
    if (!run) continue;
    const log = await (await fetch(`${base}/api/sessions/${run.id}/log`)).json() as { lines: { kind: string; text: string }[] };
    const text = log.lines.map((l) => l.text).join("\n");
    if (/not found/i.test(text)) throw new Error(`smoke launch: tool missing:\n${text}`);
    if (run.status !== "running") { console.log(`smoke launch: session ${run.id} ${run.status}, ${log.lines.length} log lines`); return; }
  }
  throw new Error("smoke launch: session still running after 120s");
};

app.whenReady().then(async () => {
  try {
    await startServer();
    registerProtocol();
    checkForUpdates = setupUpdater(() => win);
    buildMenu();
    createWindow();
    if (SMOKE) {
      const timeout = setTimeout(() => { console.error("smoke timed out"); app.exit(1); }, 30_000);
      await smoke();
      clearTimeout(timeout);
      app.quit();
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    app.exit(1);
  }
});

app.on("activate", () => { if (!win && server) createWindow(); });
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("before-quit", () => { quitting = true; stopServer(); });
app.on("will-quit", stopServer);
