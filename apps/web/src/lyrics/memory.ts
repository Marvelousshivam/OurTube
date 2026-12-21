/**
 * Per-song lyrics choices: which source to use and the timing offset. Picked
 * once, they come back every time the song plays.
 */
import type { LyricsSourceId } from './sources';

export interface LyricsMemory {
  source?: LyricsSourceId | null;
  offsetMs?: number;
}

const STORAGE_KEY = 'ourtube_lyrics_memory_v1';
const LIMIT = 800;

let cache: Map<string, LyricsMemory> | null = null;

function load(): Map<string, LyricsMemory> {
  if (cache) return cache;
  cache = new Map();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) for (const [id, mem] of JSON.parse(raw) as [string, LyricsMemory][]) cache.set(id, mem);
  } catch {
    /* start empty */
  }
  return cache;
}

function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...load()]));
  } catch {
    /* ignore */
  }
}

export function lyricsMemoryFor(trackId: string | undefined | null): LyricsMemory {
  if (!trackId) return {};
  return load().get(trackId) ?? {};
}

export function rememberLyrics(trackId: string | undefined | null, patch: LyricsMemory): void {
  if (!trackId) return;
  const map = load();
  const next = { ...(map.get(trackId) ?? {}), ...patch };
  if (!next.source) delete next.source;
  if (!next.offsetMs) delete next.offsetMs;
  map.delete(trackId);
  if (next.source || next.offsetMs) map.set(trackId, next);
  if (map.size > LIMIT) map.delete(map.keys().next().value!);
  persist();
}
