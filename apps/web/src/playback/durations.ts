/**
 * Song lengths we can trust.
 *
 * Many YouTube Music lists (home shelves, some playlists) don't send a length,
 * and the app fills those tracks with a 210 s placeholder, which used to show
 * as "3:30" everywhere. Real lengths are asked for in batches when a list is
 * shown, learnt as songs play, and kept here. Until a length is known the app
 * shows nothing rather than a made-up one.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { TrackMetadata } from '../types';

const PLACEHOLDERS = new Set([0, 180, 210, 240]);
const STORAGE_KEY = 'ourtube_track_durations_v1';
const LIMIT = 3000;

let cache: Map<string, number> | null = null;
let saveTimer = 0;

function load(): Map<string, number> {
  if (cache) return cache;
  cache = new Map();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) for (const [id, secs] of JSON.parse(raw) as [string, number][]) cache.set(id, secs);
  } catch {
    /* start empty */
  }
  return cache;
}

function save(): void {
  if (saveTimer) return;
  saveTimer = window.setTimeout(() => {
    saveTimer = 0;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...load()]));
    } catch {
      /* storage full: keep it in memory only */
    }
  }, 2000);
}

export function isPlaceholderDuration(secs: number | undefined | null): boolean {
  return !secs || !Number.isFinite(secs) || secs < 0 || PLACEHOLDERS.has(Math.round(secs));
}

/** Records the real length of a song while it plays. */
export function rememberDuration(trackId: string | undefined, secs: number): void {
  if (!trackId || !Number.isFinite(secs) || secs < 5 || secs > 6 * 3600) return;
  const map = load();
  const rounded = Math.round(secs);
  if (map.get(trackId) === rounded) return;
  map.delete(trackId);
  map.set(trackId, rounded);
  if (map.size > LIMIT) map.delete(map.keys().next().value!);
  save();
  changed();
}

/** The song's length in seconds, or null when only a placeholder is known. */
export function knownDuration(track: Pick<TrackMetadata, 'id' | 'duration'> | null | undefined): number | null {
  if (!track) return null;
  const learnt = load().get(track.id);
  if (learnt) return learnt;
  return isPlaceholderDuration(track.duration) ? null : track.duration;
}

/** Stands in for a length nobody knows, in totals and statistics only. */
const TYPICAL_SONG = 210;

/** How long a play lasted, for statistics: the real length whenever it is known. */
export function playLength(p: { trackId: string; duration?: number }): number {
  return knownDuration({ id: p.trackId, duration: p.duration ?? 0 }) ?? TYPICAL_SONG;
}

export function formatClock(secs: number): string {
  const s = Math.max(0, Math.round(secs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

/** "1 hr 12 min", "38 min", "under a minute". */
export function formatSpan(secs: number): string {
  const mins = Math.round(secs / 60);
  if (mins < 1) return 'under a minute';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (!h) return `${m} min`;
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

// ---- Asking YouTube Music ----------------------------------------------------

const BATCH = 50;
/** A very long list shouldn't turn into dozens of requests. */
const MAX_WAITING = 600;

let version = 0;
let changeTimer = 0;
const listeners = new Set<() => void>();

/** Tells the lists on screen, once for a whole batch. */
function changed(): void {
  changeTimer ||= window.setTimeout(() => {
    changeTimer = 0;
    version++;
    listeners.forEach((l) => l());
  }, 60);
}

const waiting = new Set<string>();
/** Asked before in this session, whether or not there was an answer. */
const asked = new Set<string>();
let askTimer = 0;

async function askNext(): Promise<void> {
  const ids = [...waiting].slice(0, BATCH);
  ids.forEach((id) => {
    waiting.delete(id);
    asked.add(id);
  });
  try {
    const { innertubeService } = await import('../api/innertubeService');
    for (const [id, secs] of await innertubeService.getSongLengths(ids)) rememberDuration(id, secs);
  } catch (err) {
    console.warn('[OurTube] Song lengths unavailable:', err);
  }
  askTimer = 0;
  if (waiting.size) schedule(1200);
}

function schedule(ms: number): void {
  askTimer ||= window.setTimeout(() => void askNext(), ms);
}

function want(track: Pick<TrackMetadata, 'id' | 'duration'>): void {
  if (waiting.size >= MAX_WAITING || asked.has(track.id)) return;
  // YouTube ids only: not the user's own files, not playlists.
  if (!/^[\w-]{11}$/.test(track.id) || knownDuration(track) !== null) return;
  waiting.add(track.id);
  schedule(150);
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** Looks up the missing lengths of these songs and re-renders as they arrive. */
export function useSongLengths(tracks: readonly Pick<TrackMetadata, 'id' | 'duration'>[]): number {
  const v = useSyncExternalStore(subscribe, () => version);
  const key = tracks.map((t) => t.id).join();
  useEffect(() => {
    tracks.forEach(want);
  }, [key]);
  return v;
}

/** One song's length as "3:42", or '' while it isn't known. */
export function lengthText(track: Pick<TrackMetadata, 'id' | 'duration'>): string {
  const secs = knownDuration(track);
  return secs ? formatClock(secs) : '';
}
