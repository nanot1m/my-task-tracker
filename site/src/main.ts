import tui from "./tui.html?raw";

const KEY = "tt.theme";
const root = document.documentElement;
const mq = matchMedia("(prefers-color-scheme: dark)");
const stored = () => { const v = localStorage.getItem(KEY); return v === "light" || v === "dark" ? v : null; };
const current = () => stored() ?? (mq.matches ? "dark" : "light");
const apply = () => {
  const theme = current();
  root.dataset.theme = theme;
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-theme-toggle]")) {
    b.setAttribute("aria-pressed", String(theme === "dark"));
    b.setAttribute("aria-label", theme === "dark" ? "Switch to light theme" : "Switch to dark theme");
  }
};
mq.addEventListener("change", apply);
for (const b of document.querySelectorAll("[data-theme-toggle]")) {
  b.addEventListener("click", () => { localStorage.setItem(KEY, current() === "dark" ? "light" : "dark"); apply(); });
}
apply();

const frame = document.getElementById("tui-frame");
if (frame) frame.innerHTML = tui;

for (const b of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
  b.addEventListener("click", async () => {
    const text = b.closest("pre")?.querySelector("code")?.textContent ?? "";
    try { await navigator.clipboard.writeText(text); b.textContent = "Copied"; } catch { b.textContent = "Copy failed"; }
    setTimeout(() => { b.textContent = "Copy"; }, 1500);
  });
}
