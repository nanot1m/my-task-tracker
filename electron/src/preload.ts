import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("desktop", {
  setBadge: (count: number) => ipcRenderer.send("desktop:badge", count),
  onNavigate: (cb: (page: string) => void) => { ipcRenderer.on("desktop:navigate", (_e, page: string) => cb(page)); },
  onToggleTheme: (cb: () => void) => { ipcRenderer.on("desktop:toggle-theme", () => cb()); },
});
