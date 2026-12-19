import { useEffect } from "react";
import type { PageKey } from "./shell";
import { toggleTheme } from "./theme";

export interface DesktopBridge {
  setBadge(count: number): void;
  pickFolder?(defaultPath?: string): Promise<string | null>;
  openPath?(path: string): Promise<string>;
  revealPath?(path: string): Promise<void>;
  onNavigate(cb: (page: PageKey) => void): void;
  onToggleTheme(cb: () => void): void;
}

declare global { interface Window { desktop?: DesktopBridge } }

export const pageHref = (page: PageKey, project: string) => {
  switch (page) {
    case "board": return "/";
    case "agents": return "/agents";
    case "git": return project ? `/#/git/${project}` : "/";
    case "canvas": return project ? `/#/canvas/${project}` : "/";
  }
};

export const installDesktopMenu = (bridge = window.desktop) => {
  if (!bridge) return;
  bridge.onToggleTheme(toggleTheme);
  bridge.onNavigate((page) => {
    const href = pageHref(page, localStorage.getItem("tt.project") ?? "");
    if (href === "/" && location.pathname === "/") { location.hash = ""; return; }
    location.href = href;
  });
};

export const useDesktopBadge = (count: number) => {
  useEffect(() => { window.desktop?.setBadge(count); }, [count]);
};
