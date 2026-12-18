// Turns a captured terminal frame (SGR colour codes) into an HTML fragment for the landing page.
// Usage: node site/scripts/ansi-to-html.mjs /tmp/tt-demo/tui-frame.txt site/src/tui.html
import { readFileSync, writeFileSync } from "node:fs";

const [input, output] = process.argv.slice(2);
const text = readFileSync(input, "utf8").replace(/\r/g, "").replace(/\x1b\[\?\d+[lh]/g, "").replace(/\n+$/, "");
const colors = { 30: "black", 31: "red", 32: "green", 33: "yellow", 34: "blue", 35: "magenta", 36: "cyan", 37: "white", 90: "bright-black" };
const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

let html = "";
let state = { bold: false, dim: false, color: "" };
let open = false;
const flush = () => { if (open) { html += "</span>"; open = false; } };
const emit = (s) => {
  if (!s) return;
  const classes = [state.bold && "b", state.dim && "d", state.color && `c-${state.color}`].filter(Boolean);
  if (classes.length) { if (!open) { html += `<span class="${classes.join(" ")}">`; open = true; } }
  else flush();
  html += escape(s);
};
let last = 0;
for (const m of text.matchAll(/\x1b\[([\d;]*)m/g)) {
  emit(text.slice(last, m.index));
  last = m.index + m[0].length;
  flush();
  for (const code of (m[1] || "0").split(";").map(Number)) {
    if (code === 0) state = { bold: false, dim: false, color: "" };
    else if (code === 1) state.bold = true;
    else if (code === 2) state.dim = true;
    else if (code === 22) { state.bold = false; state.dim = false; }
    else if (code === 39) state.color = "";
    else if (colors[code]) state.color = colors[code];
  }
}
emit(text.slice(last));
flush();
writeFileSync(output, html + "\n");
console.log(`wrote ${output}`);
