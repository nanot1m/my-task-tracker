import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("desktop", {
  setBadge: (count: number) => ipcRenderer.send("desktop:badge", count),
  pickFolder: (defaultPath?: string): Promise<string | null> => ipcRenderer.invoke("desktop:pick-folder", defaultPath),
  openPath: (path: string): Promise<string> => ipcRenderer.invoke("desktop:open-path", path),
  revealPath: (path: string): Promise<void> => ipcRenderer.invoke("desktop:reveal-path", path),
  onNavigate: (cb: (page: string) => void) => { ipcRenderer.on("desktop:navigate", (_e, page: string) => cb(page)); },
  onToggleTheme: (cb: () => void) => { ipcRenderer.on("desktop:toggle-theme", () => cb()); },
});
