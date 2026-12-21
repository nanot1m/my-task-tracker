import { Store } from "../store.js";
import type { SessionManager } from "../sessions/index.js";
import { AutoMerger } from "./automerge.js";
import { Cleaner } from "./cleaner.js";
import { PrStatusPoller } from "./prstatus.js";
import { IssueLinker } from "./issues.js";
import { checkReviews } from "./review.js";
import { MainUpdater } from "../autoupdate.js";

export interface WatcherConfig {
  patchDir: string;
  prPollMs: number;
  reviewPollMs: number;
  autoMergePollMs: number;
  cleanupMs: number;
}

export interface Watchers { prStatus: PrStatusPoller; autoMerger: AutoMerger; cleaner: Cleaner; mainUpdater: MainUpdater; onMerged: (taskId: string) => void }

export const startWatchers = (store: Store, sessions: SessionManager, cfg: WatcherConfig, broadcast: () => void, onUpdated: (projectId: string) => void = () => {}): Watchers => {
  const prStatus = new PrStatusPoller(store, broadcast);
  const mainUpdater = new MainUpdater(store, onUpdated);
  const onMerged = (taskId: string) => { void mainUpdater.afterMerge(taskId); sessions.requestSchedule(`PR of ${taskId} merged`); };
  const autoMerger = new AutoMerger(store, (taskId) => { broadcast(); void prStatus.refreshTask(taskId); sessions.requestSchedule(`auto-merge of ${taskId} finished`); }, onMerged);
  sessions.onConflictResolved = (taskId) => { void prStatus.refreshTask(taskId); sessions.requestSchedule(`conflict resolution of ${taskId} finished`); };
  const issues = new IssueLinker(store, broadcast);
  sessions.onPrCheck = (taskId) => { void prStatus.refreshTask(taskId); void issues.tick(); };
  setInterval(() => { void prStatus.tick(); void issues.tick(); }, cfg.prPollMs).unref();
  setTimeout(() => void prStatus.tick(), 2000).unref();
  setInterval(() => checkReviews(store, broadcast, onMerged), cfg.reviewPollMs).unref();
  setInterval(() => autoMerger.poll(), cfg.autoMergePollMs).unref();
  setTimeout(() => checkReviews(store, broadcast, onMerged), 3000).unref();
  const cleaner = new Cleaner(store, { patchDir: cfg.patchDir }, broadcast);
  setTimeout(() => cleaner.sweepAll(), 5000).unref();
  setInterval(() => cleaner.sweepAll(), cfg.cleanupMs).unref();
  return { prStatus, autoMerger, cleaner, mainUpdater, onMerged };
};
