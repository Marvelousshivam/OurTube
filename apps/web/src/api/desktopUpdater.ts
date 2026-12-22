/**
 * Desktop auto-update (Tauri only).
 *
 * Releases are published to GitHub Releases by .github/workflows/release.yml.
 * Each one carries a `latest.json` plus a signed installer; the updater plugin
 * refuses anything not signed with the key whose public half is in
 * tauri.conf.json, so a tampered download cannot be installed.
 */
import { create } from 'zustand';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { getVersion } from '@tauri-apps/api/app';
import { isDesktopApp } from './desktop';

type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'error';

interface UpdaterState {
  status: UpdateStatus;
  currentVersion: string | null;
  availableVersion: string | null;
  notes: string | null;
  /** 0-1 while downloading, null when the size is unknown. */
  progress: number | null;
  error: string | null;
  /** The user closed the banner for this version. */
  dismissedVersion: string | null;
  checkNow: (manual?: boolean) => Promise<void>;
  installNow: () => Promise<void>;
  dismiss: () => void;
}

const FIRST_CHECK_DELAY_MS = 20_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

let pending: Update | null = null;

export const useUpdaterStore = create<UpdaterState>((set, get) => ({
  status: 'idle',
  currentVersion: null,
  availableVersion: null,
  notes: null,
  progress: null,
  error: null,
  dismissedVersion: null,

  checkNow: async (manual = false) => {
    if (!isDesktopApp()) return;
    const busy = get().status;
    if (busy === 'checking' || busy === 'downloading' || busy === 'installing') return;
    set({ status: 'checking', error: null });
    try {
      if (!get().currentVersion) set({ currentVersion: await getVersion() });
      const update = await check();
      if (update) {
        pending = update;
        set({
          status: 'available',
          availableVersion: update.version,
          notes: update.body ?? null,
          // A manual check shows the banner again even if it was dismissed.
          dismissedVersion: manual ? null : get().dismissedVersion
        });
      } else {
        pending = null;
        set({ status: 'up-to-date', availableVersion: null, notes: null });
      }
    } catch (err) {
      // No release yet, offline, or GitHub unreachable. Only a manual check
      // reports it; background checks stay quiet.
      console.warn('[OurTube Updater] Check failed:', err);
      set({ status: manual ? 'error' : 'idle', error: manual ? String(err) : null });
    }
  },

  installNow: async () => {
    const update = pending;
    if (!update) return;
    let total = 0;
    let received = 0;
    set({ status: 'downloading', progress: null, error: null });
    try {
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0;
        } else if (event.event === 'Progress') {
          received += event.data.chunkLength;
          set({ progress: total > 0 ? Math.min(1, received / total) : null });
        } else if (event.event === 'Finished') {
          set({ status: 'installing', progress: 1 });
        }
      });
      // On Windows the installer closes the app itself; elsewhere restart.
      await relaunch();
    } catch (err) {
      console.warn('[OurTube Updater] Install failed:', err);
      set({ status: 'error', error: String(err) });
    }
  },

  dismiss: () => set({ dismissedVersion: get().availableVersion })
}));

let started = false;

/** Background checks: shortly after launch, then every few hours. */
export function startUpdateChecks(): () => void {
  if (!isDesktopApp() || started) return () => {};
  started = true;
  getVersion()
    .then((v) => useUpdaterStore.setState({ currentVersion: v }))
    .catch(() => {});
  const first = window.setTimeout(() => useUpdaterStore.getState().checkNow(), FIRST_CHECK_DELAY_MS);
  const every = window.setInterval(() => useUpdaterStore.getState().checkNow(), CHECK_EVERY_MS);
  return () => {
    started = false;
    window.clearTimeout(first);
    window.clearInterval(every);
  };
}
