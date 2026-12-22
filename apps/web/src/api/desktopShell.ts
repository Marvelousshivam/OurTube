/**
 * Desktop shell sync (Tauri only).
 *
 * The player lives in the main window. This module:
 * - pushes the current track and play state to the OS media controls and the
 *   tray tooltip (Rust `media_update`), for both the HTML and the DAC engine;
 * - sends a small snapshot to the mini player window (`player-snapshot`);
 * - turns `player-command` events (tray menu, media keys, Windows media flyout,
 *   mini player) into player store actions;
 * - keeps the close-to-tray setting in sync with Rust.
 */
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen, type UnlistenFn } from '@tauri-apps/api/event';
import { usePlayerStore } from '../store/playerStore';
import { useSettingsStore } from '../store/settingsStore';
import { useTasteStore } from '../store/tasteStore';
import { isDesktopApp } from './desktop';
import { startAudioBands } from '../audio/audioBands';
import { startSoundSync } from '../audio/soundSync';
import { startHotkeys } from './hotkeys';
import { currentThemeTokens } from '../theme/themeEngine';

export interface MiniPlayerSnapshot {
  hasTrack: boolean;
  title: string;
  artist: string;
  artworkUrl: string | null;
  isPlaying: boolean;
  isBuffering: boolean;
  position: number;
  duration: number;
  isLiked: boolean;
  badge: string | null;
  /** Main window's current M3 colours, so the mini player matches the artwork. */
  colors: Record<string, string>;
}

interface PlayerCommand {
  action: string;
  value?: number;
}

const THEME_VARS = [
  '--md-sys-color-primary',
  '--md-sys-color-on-primary',
  '--md-sys-color-primary-container',
  '--md-sys-color-on-primary-container',
  '--md-sys-color-secondary-container',
  '--md-sys-color-surface',
  '--md-sys-color-surface-container',
  '--md-sys-color-surface-container-high',
  '--md-sys-color-on-surface',
  '--md-sys-color-on-surface-variant',
  '--md-sys-color-outline-variant'
];

function currentColors(): Record<string, string> {
  // The theme's target colours: the page's own values may be mid-fade or
  // see-through (frosted surfaces), which the mini window can't use.
  const tokens = currentThemeTokens();
  const style = getComputedStyle(document.documentElement);
  const out: Record<string, string> = {};
  for (const name of THEME_VARS) {
    const value = tokens[name] ?? style.getPropertyValue(name).trim();
    if (value) out[name] = value;
  }
  return out;
}

function snapshot(): MiniPlayerSnapshot {
  const s = usePlayerStore.getState();
  const track = s.currentTrack;
  return {
    hasTrack: Boolean(track),
    title: track?.title ?? '',
    artist: track?.artist ?? '',
    artworkUrl: track?.highResThumbnailUrl || track?.thumbnailUrl || null,
    isPlaying: s.isPlaying,
    isBuffering: s.isBuffering,
    position: s.currentTime || 0,
    duration: s.duration || track?.duration || 0,
    isLiked: track ? useTasteStore.getState().isLiked(track.id) : false,
    badge: s.activeStreamSpec?.shortBadgeText ?? null,
    colors: currentColors()
  };
}

function runCommand({ action, value }: PlayerCommand): void {
  const store = usePlayerStore.getState();
  switch (action) {
    case 'toggle':
      store.togglePlay();
      break;
    case 'play':
      if (!store.isPlaying) store.togglePlay();
      break;
    case 'pause':
      if (store.isPlaying) store.togglePlay();
      break;
    case 'next':
      store.nextTrack();
      break;
    case 'previous':
      store.prevTrack();
      break;
    case 'seek':
      if (typeof value === 'number') store.seek(Math.max(0, value));
      break;
    case 'seekBy':
      if (typeof value === 'number') {
        const max = store.duration || Infinity;
        store.seek(Math.min(max, Math.max(0, (store.currentTime || 0) + value)));
      }
      break;
    case 'volume':
      if (typeof value === 'number') store.setVolume(Math.max(0, Math.min(1, value)));
      break;
    case 'volumeBy':
      if (typeof value === 'number') store.setVolume(Math.max(0, Math.min(1, store.volume + value)));
      break;
    case 'like':
      if (store.currentTrack) useTasteStore.getState().toggleLikeTrack(store.currentTrack);
      break;
    default:
      break;
  }
}

let started = false;

/** Starts the sync. Safe to call more than once; does nothing outside Tauri. */
export function startDesktopShell(): () => void {
  if (!isDesktopApp() || started) return () => {};
  started = true;
  startAudioBands();
  startSoundSync();
  const stopHotkeys = startHotkeys();

  const unlisteners: Promise<UnlistenFn>[] = [];
  unlisteners.push(listen<PlayerCommand>('player-command', (e) => runCommand(e.payload)));
  unlisteners.push(listen('mini-ready', () => pushMini(true)));

  // ---- Mini player snapshots ----
  let lastMini = '';
  let lastMiniPosition = -1;
  const pushMini = (force = false) => {
    const snap = snapshot();
    // Position alone changes every frame; send it at most about once a second.
    const { position, ...rest } = snap;
    const key = JSON.stringify(rest);
    if (!force && key === lastMini && Math.abs(position - lastMiniPosition) < 1) return;
    lastMini = key;
    lastMiniPosition = position;
    emitTo('mini', 'player-snapshot', snap).catch(() => {});
  };

  // ---- OS media controls ----
  let lastTrackId: string | null = null;
  let lastDuration = 0;
  let lastPlaying: boolean | null = null;
  let lastReportedPosition = 0;
  const pushMedia = () => {
    const s = usePlayerStore.getState();
    const track = s.currentTrack;
    if (!track) {
      if (lastTrackId !== null) {
        lastTrackId = null;
        lastPlaying = null;
        invoke('media_update', { update: { track: null, playing: null, positionSec: null } }).catch(
          () => {}
        );
      }
      return;
    }
    const duration = s.duration || track.duration || 0;
    // Metadata is resent when the track changes, or when its real length
    // arrives after the stream resolves (the timeline needs it).
    const trackChanged = track.id !== lastTrackId || Math.abs(duration - lastDuration) > 1;
    const playChanged = s.isPlaying !== lastPlaying;
    // A jump that playback alone can't explain is a seek.
    const expected = lastReportedPosition;
    const seeked = Math.abs((s.currentTime || 0) - expected) > 3;
    if (!trackChanged && !playChanged && !seeked) {
      if (s.isPlaying) lastReportedPosition = s.currentTime || 0;
      return;
    }
    lastTrackId = track.id;
    lastDuration = duration;
    lastPlaying = s.isPlaying;
    lastReportedPosition = s.currentTime || 0;
    invoke('media_update', {
      update: {
        track: trackChanged
          ? {
              title: track.title,
              artist: track.artist,
              album: track.album ?? null,
              artworkUrl: track.highResThumbnailUrl || track.thumbnailUrl || null,
              durationSec: duration || null
            }
          : null,
        playing: s.isPlaying,
        positionSec: s.currentTime || 0
      }
    }).catch(() => {});
  };

  const unsubscribePlayer = usePlayerStore.subscribe(() => {
    pushMedia();
    pushMini();
  });
  // Likes live in another store; the mini player's heart should follow them.
  const unsubscribeTaste = useTasteStore.subscribe(() => pushMini());

  // Close-to-tray preference.
  const syncCloseToTray = () =>
    invoke('shell_set_close_to_tray', {
      enabled: useSettingsStore.getState().closeToTray
    }).catch(() => {});
  syncCloseToTray();
  const unsubscribeSettings = useSettingsStore.subscribe((state, prev) => {
    if (state.closeToTray !== prev.closeToTray) syncCloseToTray();
  });

  pushMedia();

  return () => {
    started = false;
    stopHotkeys();
    unsubscribePlayer();
    unsubscribeTaste();
    unsubscribeSettings();
    unlisteners.forEach((p) => p.then((off) => off()).catch(() => {}));
  };
}

export function toggleMiniPlayer(): void {
  if (!isDesktopApp()) return;
  invoke('mini_player_toggle').catch(() => {});
}
