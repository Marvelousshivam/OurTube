/**
 * Song lengths we can trust.
 *
 * Many YouTube Music lists (home shelves, some playlists) don't send a length,
 * and the app fills those tracks with a 210 s placeholder, which used to show
 * as "3:30" everywhere in the queue. Real lengths are learnt as songs play and
 * kept here, so a song shows its true length once it has been played.
 */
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
}

/** The song's length in seconds, or null when only a placeholder is known. */
export function knownDuration(track: Pick<TrackMetadata, 'id' | 'duration'> | null | undefined): number | null {
  if (!track) return null;
  const learnt = load().get(track.id);
  if (learnt) return learnt;
  return isPlaceholderDuration(track.duration) ? null : track.duration;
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
