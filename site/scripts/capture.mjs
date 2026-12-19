// Captures landing-page screenshots from a running board server with headless Chrome.
// Usage: CANVAS_OPS=site/scripts/demo-canvas.json node site/scripts/capture.mjs http://localhost:4799 <project-id> <task-id>
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const [base, project, taskId] = process.argv.slice(2);
if (!base || !project || !taskId) throw new Error("usage: capture.mjs <server url> <project id> <task id>");
const out = new URL("../public/shots/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });

if (process.env.CANVAS_OPS) {
  const r = await fetch(`${base}/api/projects/${project}/canvas`, { method: "PATCH", headers: { "content-type": "application/json" }, body: readFileSync(process.env.CANVAS_OPS) });
  console.log("canvas", r.status);
}

const chromeBin = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = 9333;
const chrome = spawn(chromeBin, [
  "--headless=new", `--remote-debugging-port=${port}`, "--user-data-dir=/tmp/tt-demo/chrome-profile",
  "--no-first-run", "--hide-scrollbars", "--force-device-scale-factor=2", "--window-size=1440,900", "about:blank",
], { stdio: "ignore" });

const until = async (fn, tries = 50) => { for (let i = 0; i < tries; i++) { try { return await fn(); } catch { await sleep(200); } } throw new Error("timed out"); };
const targets = await until(async () => { const r = await fetch(`http://127.0.0.1:${port}/json`); const l = await r.json(); if (!l.length) throw 0; return l; });
const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
await new Promise((ok) => ws.addEventListener("open", ok));
let seq = 0;
const pending = new Map();
ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } });
const cdp = (method, params = {}) => new Promise((ok, fail) => {
  const id = ++seq;
  pending.set(id, (d) => d.error ? fail(new Error(`${method}: ${d.error.message}`)) : ok(d.result));
  ws.send(JSON.stringify({ id, method, params }));
});

await cdp("Page.enable");
await cdp("Runtime.enable");
const evaluate = async (expression) => (await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;
const theme = (t) => cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: t }] });
const viewport = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
// A full reload per page keeps hash routes and localStorage changes from leaking between shots.
const goto = async (path, wait = 1500) => {
  await cdp("Page.navigate", { url: "about:blank" });
  await sleep(200);
  await cdp("Page.navigate", { url: base + path });
  await sleep(wait);
};
const prefs = (layout) => evaluate(`localStorage.removeItem("tt.theme"); localStorage.setItem("tt.project", ${JSON.stringify(project)}); localStorage.setItem("tt.layout", ${JSON.stringify(JSON.stringify(layout))}); 1`);
// First visits sometimes stall on a lazy chunk or a fetch; reload until the element is there.
const settle = async (path, selector, wait = 1500) => {
  for (let attempt = 0; attempt < 4; attempt++) {
    await goto(path, 1000);
    try {
      await until(async () => { if (!(await evaluate(`!!document.querySelector(${JSON.stringify(selector)})`))) throw 0; }, 40);
      await sleep(wait);
      return;
    } catch { console.error(`retrying ${path}: no ${selector}`); }
  }
  throw new Error(`gave up on ${path}`);
};
const shot = async (name) => {
  const { data } = await cdp("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${out}${name}.png`, Buffer.from(data, "base64"));
  console.log("wrote", name);
};

for (const t of ["light", "dark"]) {
  await theme(t);
  await viewport(1440, 900);
  await goto(`/#/`);
  await prefs({ sidebarOpen: false, open: false });
  await goto(`/#/`);
  await shot(`board-${t}`);

  await prefs({ sidebarOpen: false, open: true, tab: "chat", right: 480 });
  await settle(`/#/`, ".msg.bot");
  await shot(`chat-${t}`);

  await goto(`/agents`);
  await evaluate(`document.querySelectorAll("details").forEach(d => d.open = true)`);
  await sleep(500);
  await shot(`agents-${t}`);

  await prefs({ sidebarOpen: false, open: false });
  await settle(`/#/canvas/${project}`, ".excalidraw canvas", 2500);
  await shot(`canvas-${t}`);

  await settle(`/#/git/${project}`, ".git-branch", 2500);
  await shot(`git-${t}`);
}
await theme("light");
await viewport(430, 860);
await goto(`/#/`);
await prefs({ sidebarOpen: false, open: false });
await goto(`/#/`);
await shot("board-mobile");

ws.close();
chrome.kill();
