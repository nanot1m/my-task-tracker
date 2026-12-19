// Click-to-render benchmark: node scripts/bench-click-latency.mjs <build-dir> <label> [trials]
// Starts the board server from <build-dir> (needs dist/ and web/dist/) with a throwaway HOME, drives headless
// Chrome over CDP, clicks "Ready" on a backlog card while tracing, and reports click -> DOM update -> first paint.
// Env: TT_BENCH_DIR (scratch dir, default /tmp/tt-bench) must hold repo/ (a git repo to register as the project)
// and bin/claude (a stand-in agent, e.g. a script that sleeps); TT_BENCH_CHROME overrides the Chrome binary.
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const [build, label, trialsArg] = process.argv.slice(2);
const trials = Number(trialsArg ?? 5);
const DIR = process.env.TT_BENCH_DIR ?? "/tmp/tt-bench";
const CHROME = process.env.TT_BENCH_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 4790 + Math.floor(Math.random() * 100);
const CDP = 9300 + Math.floor(Math.random() * 100);
const HOME = `${DIR}/home-${label}`;
rmSync(HOME, { recursive: true, force: true });
mkdirSync(HOME, { recursive: true });
// Pin every tracker path under the scratch HOME so an inherited TT_DB can never point the bench at a real board.
const { TT_DEV, TT_ACTOR, TT_DESKTOP_STATE, ...inherited } = process.env;
const env = { ...inherited, HOME, PORT: String(PORT), TT_DB: `${HOME}/.my-task-tracker/tasks.db`, TT_CLAUDE_BIN: `${DIR}/bin/claude`, TT_WORKDIR: DIR, TT_MAX_SESSIONS: "50", TT_MAX_PER_GOAL: "50" };

execFileSync("node", [`${build}/dist/cli.js`, "project", "add", "benchrepo", `${DIR}/repo`], { env, stdio: "pipe" });
const server = spawn("node", [`${build}/dist/server.js`], { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
await new Promise((r) => server.stdout.on("data", (d) => { if (String(d).includes("board:")) r(); }));
server.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));

const chrome = spawn(CHROME,
  [`--headless=new`, `--remote-debugging-port=${CDP}`, `--user-data-dir=${DIR}/chrome-${label}`, "--no-first-run", "--window-size=1600,1000", "about:blank"],
  { stdio: "ignore", detached: true });
let version;
for (let i = 0; i < 50 && !version; i++) { try { version = await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json(); } catch { await sleep(200); } }

const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let seq = 0;
const waiting = new Map();
let traceChunks = [];
let traceDone = null;
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id) { const w = waiting.get(msg.id); waiting.delete(msg.id); msg.error ? w.reject(new Error(JSON.stringify(msg.error))) : w.resolve(msg.result); return; }
  if (msg.method === "Tracing.dataCollected") traceChunks.push(...msg.params.value);
  else if (msg.method === "Tracing.tracingComplete") traceDone?.();
};
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = ++seq;
  waiting.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params, sessionId }));
});
const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const page = (method, params) => send(method, params, sessionId);
const evaluate = async (expression) => (await page("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;
await page("Page.enable");
await page("Runtime.enable");
await page("Page.navigate", { url: `http://localhost:${PORT}/` });
for (let i = 0; i < 100; i++) { if (await evaluate(`document.querySelectorAll(".column").length > 0`)) break; await sleep(100); }

const api = (path, body) => fetch(`http://localhost:${PORT}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());

const results = [];
for (let n = 0; n < trials; n++) {
  const task = await api("/api/tasks", { title: `bench ${n}`, project: "benchrepo" });
  for (let i = 0; i < 100; i++) { if (await evaluate(`!!document.querySelector('[data-task-id="${task.id}"] button.move')`)) break; await sleep(50); }
  await sleep(300);
  traceChunks = [];
  await page("Tracing.start", { categories: "devtools.timeline,disabled-by-default-devtools.timeline,blink.user_timing", transferMode: "ReportEvents" });
  await sleep(100);
  const r = await evaluate(`new Promise((resolve) => {
    const id = ${JSON.stringify(task.id)};
    const card = () => document.querySelector('[data-task-id="' + id + '"]');
    // Pickup may already have moved the card on to In progress by the time the snapshot arrives.
    const inTodo = () => { const col = card()?.closest(".column"); return !!col && !col.classList.contains("backlog"); };
    const pending = () => { const b = card()?.querySelector("button.move"); return !!b && (b.disabled || b.getAttribute("aria-busy") === "true"); };
    const out = { dom: null, pending: null };
    const mo = new MutationObserver(() => {
      if (out.pending === null && pending()) { out.pending = performance.now() - t0; performance.mark("pending"); }
      if (out.dom === null && inTodo()) { out.dom = performance.now() - t0; performance.mark("dom-updated"); }
      if (out.dom !== null) { mo.disconnect(); requestAnimationFrame(() => setTimeout(() => resolve(out), 200)); }
    });
    mo.observe(document.body, { subtree: true, childList: true, attributes: true });
    const t0 = performance.now();
    performance.mark("click");
    card().querySelector("button.move").click();
    setTimeout(() => { mo.disconnect(); resolve({ ...out, timeout: true }); }, 15000);
  })`);
  const done = new Promise((res) => (traceDone = res));
  await page("Tracing.end");
  await done;
  const mark = (name) => traceChunks.find((e) => e.cat.includes("blink.user_timing") && e.name === name)?.ts;
  const click = mark("click"), dom = mark("dom-updated"), pend = mark("pending");
  const paintAfter = (ts) => ts === undefined ? undefined : traceChunks.filter((e) => e.name === "Paint" && e.ts >= ts).map((e) => e.ts).sort((a, b) => a - b)[0];
  const ms = (a, b) => (a === undefined || b === undefined ? null : Math.round((b - a) / 100) / 10);
  results.push({ trial: n, pendingMs: ms(click, pend), domMs: ms(click, dom), paintMs: ms(click, paintAfter(dom)), pendingPaintMs: ms(click, paintAfter(pend)), timeout: r.timeout ?? false });
  console.log(label, JSON.stringify(results.at(-1)));
}
const med = (k) => { const v = results.map((r) => r[k]).filter((x) => x !== null).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
console.log(`${label} median: pending-paint ${med("pendingPaintMs")} ms, dom ${med("domMs")} ms, paint ${med("paintMs")} ms`);

try { process.kill(-chrome.pid, "SIGKILL"); } catch { /* gone */ }
try { process.kill(-server.pid, "SIGTERM"); } catch { /* gone */ }
await sleep(500);
try { process.kill(-server.pid, "SIGKILL"); } catch { /* gone */ }
execFileSync("git", ["worktree", "prune"], { cwd: `${DIR}/repo` });
process.exit(0);
