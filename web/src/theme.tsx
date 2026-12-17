import { Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";

export type Theme = "light" | "dark";
const KEY = "tt.theme";
const mq = matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

const stored = (): Theme | null => {
  const v = localStorage.getItem(KEY);
  return v === "light" || v === "dark" ? v : null;
};
const current = (): Theme => stored() ?? (mq.matches ? "dark" : "light");

const sync = () => {
  document.documentElement.dataset.theme = current();
  for (const l of listeners) l();
};
mq.addEventListener("change", sync);

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export const useTheme = () => useSyncExternalStore(subscribe, current);

export const toggleTheme = () => {
  localStorage.setItem(KEY, current() === "dark" ? "light" : "dark");
  sync();
};

export function ThemeToggle() {
  const dark = useTheme() === "dark";
  return (
    <button className="quiet toggle" onClick={toggleTheme} title={dark ? "Switch to light theme" : "Switch to dark theme"} aria-label="Toggle theme">
      {dark ? <Moon /> : <Sun />}
    </button>
  );
}
