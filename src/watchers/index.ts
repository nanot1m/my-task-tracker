import { Store } from "../store.js";
import type { SessionManager } from "../sessions/index.js";
import { AutoMerger } from "./automerge.js";
import { Cleaner } from "./cleaner.js";
import { PrStatusPoller } from "./prstatus.js";
import { checkReviews } from "./review.js";

export interface WatcherConfig {
  patchDir: string;
  prPollMs: number;
  reviewPollMs: number;
  autoMergePollMs: number;
  cleanupMs: number;
}

export interface Watchers { prStatus: PrStatusPoller; autoMerger: AutoMerger; cleaner: Cleaner }

export const startWatchers = (store: Store, sessions: SessionManager, cfg: WatcherConfig, broadcast: () => void): Watchers => {
  const prStatus = new PrStatusPoller(store, broadcast);
  const autoMerger = new AutoMerger(store, (taskId) => { broadcast(); void prStatus.refreshTask(taskId); });
  sessions.onConflictResolved = (taskId) => void prStatus.refreshTask(taskId);
  setInterval(() => void prStatus.tick(), cfg.prPollMs).unref();
  setTimeout(() => void prStatus.tick(), 2000).unref();
  setInterval(() => checkReviews(store, broadcast), cfg.reviewPollMs).unref();
  setInterval(() => autoMerger.poll(), cfg.autoMergePollMs).unref();
  setTimeout(() => checkReviews(store, broadcast), 3000).unref();
  const cleaner = new Cleaner(store, { patchDir: cfg.patchDir }, broadcast);
  setTimeout(() => cleaner.sweepAll(), 5000).unref();
  setInterval(() => cleaner.sweepAll(), cfg.cleanupMs).unref();
  return { prStatus, autoMerger, cleaner };
};
