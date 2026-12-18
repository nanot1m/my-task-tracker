import { app, dialog, type BrowserWindow } from "electron";
import { autoUpdater, type UpdateInfo } from "electron-updater";

const feedUrl = process.env.TT_UPDATE_URL;
const enabled = app.isPackaged || Boolean(feedUrl);

let manual = false;
let busy = false;

const box = (win: BrowserWindow | null, options: Electron.MessageBoxOptions) =>
  win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);

export const setupUpdater = (getWindow: () => BrowserWindow | null) => {
  const check = async () => {
    manual = true;
    if (!enabled) {
      await box(getWindow(), { type: "info", message: "Updates are only available in packaged builds." });
      return;
    }
    if (busy) return;
    busy = true;
    try { await autoUpdater.checkForUpdates(); } catch { /* reported via the error event */ } finally { busy = false; }
  };
  if (!enabled) return check;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  if (feedUrl) {
    autoUpdater.forceDevUpdateConfig = true;
    autoUpdater.setFeedURL({ provider: "generic", url: feedUrl });
  }

  autoUpdater.on("update-available", (info: UpdateInfo) => {
    if (manual) void box(getWindow(), { type: "info", message: `Downloading Tasks ${info.version}…`, detail: "You will be asked to restart when it is ready." });
  });
  autoUpdater.on("update-not-available", () => {
    if (manual) void box(getWindow(), { type: "info", message: "You're up to date", detail: `Tasks ${app.getVersion()} is the latest version.` });
  });
  autoUpdater.on("error", (err: Error) => {
    console.error("updater:", err.message);
    if (manual) void box(getWindow(), { type: "error", message: "Could not check for updates", detail: err.message });
  });
  autoUpdater.on("update-downloaded", async (info: UpdateInfo) => {
    const { response } = await box(getWindow(), {
      type: "info",
      message: `Tasks ${info.version} is ready to install`,
      detail: "Restart now to update, or it will be installed when you quit.",
      buttons: ["Restart now", "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) autoUpdater.quitAndInstall();
  });

  setTimeout(() => { manual = false; busy = true; autoUpdater.checkForUpdates().catch(() => {}).finally(() => { busy = false; }); }, 5_000);
  return check;
};
