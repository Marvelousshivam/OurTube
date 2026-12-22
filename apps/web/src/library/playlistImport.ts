/**
 * Playlist import: reads a song list from a CSV (Spotify exports made with
 * Exportify, TuneMyMusic, Soundiiz and the like) or pasted text, and finds each
 * song on YouTube Music.
 */
import { innertubeService } from '../api/innertubeService';
import type { TrackMetadata } from '../types';

export interface WantedSong {
  title: string;
  artist: string;
  album?: string;
  duration?: number;
}
export type MatchState = 'waiting' | 'searching' | 'matched' | 'unsure' | 'missing' | 'failed';
export interface ImportRow {
  wanted: WantedSong;
  state: MatchState;
  match?: TrackMetadata;
  /** Other results, for choosing by hand. */
  options: TrackMetadata[];
}

// ---- Reading the list ------------------------------------------------------

/** RFC 4180 CSV: quoted fields may hold separators, quotes ("") and line breaks. */
export function parseCsv(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === sep) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field || row.length) rows.push([...row, field]);
  return rows.filter((r) => r.some((f) => f.trim()));
}

const HEADERS = {
  title: ['track name', 'track title', 'song name', 'song title', 'track', 'title', 'song', 'name'],
  artist: ['artist name(s)', 'artist names', 'artist name', 'track artist', 'album artist name(s)', 'artists', 'artist'],
  album: ['album name', 'album title', 'album'],
  duration: ['track duration (ms)', 'duration (ms)', 'duration_ms', 'track duration', 'duration', 'length', 'time']
};

function findColumns(header: string[]): Record<keyof typeof HEADERS, number> {
  const cells = header.map((h) => h.trim().toLowerCase());
  const find = (names: string[]) => names.map((n) => cells.indexOf(n)).find((i) => i >= 0) ?? -1;
  return { title: find(HEADERS.title), artist: find(HEADERS.artist), album: find(HEADERS.album), duration: find(HEADERS.duration) };
}

function readDuration(raw: string | undefined, header: string): number | undefined {
  if (!raw) return undefined;
  if (raw.includes(':')) {
    const n = raw.split(':').reduce((a, p) => a * 60 + Number(p), 0);
    return n > 0 ? n : undefined;
  }
  const n = Number(raw);
  if (!(n > 0)) return undefined;
  return /ms/i.test(header) || n > 5000 ? n / 1000 : n;
}

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();

function fromText(text: string): WantedSong[] {
  const out: WantedSong[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = tidy(raw.replace(/\t/g, ' - '));
    // List numbers and trailing lengths: "12. Song - Artist 3:45"
    line = line.replace(/^(?:\d{1,4}\s*[.)\]:]|[-*•])\s+/, '').replace(/\s*[-–(\[]?\s*\d{1,2}:\d{2}(?::\d{2})?[)\]]?$/, '');
    if (!line || /^https?:\/\/\S+$/.test(line)) continue;
    const by = line.match(/^["“]?(.+?)["”]?\s+by\s+(.+)$/i);
    const dash = line.split(/\s+[-–—|]\s+/);
    if (dash.length >= 2) out.push({ artist: tidy(dash[0]), title: tidy(dash.slice(1).join(' - ')) });
    else if (by) out.push({ title: tidy(by[1]), artist: tidy(by[2]) });
    else out.push({ title: line, artist: '' });
  }
  return out;
}

export function readSongList(input: string): WantedSong[] {
  const text = input.replace(/^\uFEFF/, '').trim();
  if (!text) return [];
  const firstLine = text.slice(0, text.search(/[\r\n]|$/));
  for (const sep of [',', ';', '\t']) {
    if (!firstLine.includes(sep)) continue;
    const rows = parseCsv(text, sep);
    const col = findColumns(rows[0]);
    if (col.title < 0 || col.artist < 0) continue;
    return rows
      .slice(1)
      .map((r) => ({
        title: tidy(r[col.title] ?? ''),
        // Several artists come as "A,B" or "A;B": the first is enough to search with.
        artist: tidy(r[col.artist] ?? ''),
        album: col.album >= 0 ? tidy(r[col.album] ?? '') || undefined : undefined,
        duration: col.duration >= 0 ? readDuration(r[col.duration]?.trim(), rows[0][col.duration]) : undefined
      }))
      .filter((s) => s.title);
  }
  return fromText(text);
}

// ---- Finding each song -----------------------------------------------------

const NOISE = /\s*[([](?:feat|ft|with|prod|official|lyric|audio|video|remaster|explicit|from |mono|stereo|bonus)[^)\]]*[)\]]/gi;
const DASH_NOISE = /\s+-\s+(?:.*remaster(?:ed)?.*|single version|radio edit|mono|stereo|from .*|bonus track)$/i;

function plain(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(NOISE, '').replace(DASH_NOISE, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** 0–1: shared words, so order and extras matter little. */
function similar(a: string, b: string): number {
  const x = plain(a);
  const y = plain(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const s = new Set(x.split(' '));
  const t = new Set(y.split(' '));
  let shared = 0;
  s.forEach((w) => t.has(w) && shared++);
  return (2 * shared) / (s.size + t.size);
}

const VERSION = /\b(live|remix|karaoke|instrumental|cover|acoustic|sped up|slowed|8d|reverb|nightcore|tribute)\b/i;

export function scoreMatch(want: WantedSong, got: TrackMetadata): number {
  const title = similar(want.title, got.title);
  const artists = want.artist.split(/\s*[,;&/]\s*/).filter(Boolean);
  const artist = want.artist ? Math.max(similar(want.artist, got.artist), ...artists.map((a) => (plain(got.artist).includes(plain(a)) && plain(a) ? 1 : similar(a, got.artist)))) : 0.7;
  let score = title * 0.6 + artist * 0.4;
  if (want.duration && got.duration) {
    const off = Math.abs(want.duration - got.duration);
    score += off <= 4 ? 0.06 : off > 25 ? -0.15 : 0;
  }
  // A live take or remix is a different song unless that's what was asked for.
  const v = got.title.match(VERSION)?.[0].toLowerCase();
  if (v && !want.title.toLowerCase().includes(v)) score -= 0.25;
  return score;
}

const isSong = (t: TrackMetadata) => /^[\w-]{11}$/.test(t.id);

export async function findSong(want: WantedSong): Promise<Pick<ImportRow, 'state' | 'match' | 'options'>> {
  const lead = want.artist.split(/\s*[,;]\s*/)[0];
  const query = `${want.title.replace(NOISE, '').replace(DASH_NOISE, '')} ${lead}`.trim();
  const found = (await innertubeService.search(query, 'songs')).filter(isSong);
  const ranked = found.map((t) => ({ t, s: scoreMatch(want, t) })).sort((a, b) => b.s - a.s);
  const options = ranked.slice(0, 6).map((r) => r.t);
  const best = ranked[0];
  if (!best || best.s < 0.45) return { state: 'missing', options };
  return { state: best.s >= 0.78 ? 'matched' : 'unsure', match: best.t, options };
}

/** Works through the list a few songs at a time, reporting each as it changes. */
export async function matchSongs(rows: ImportRow[], onChange: (index: number, change: Partial<ImportRow>) => void, signal: AbortSignal): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < rows.length && !signal.aborted) {
      const i = next++;
      if (rows[i].state !== 'waiting' && rows[i].state !== 'failed') continue;
      onChange(i, { state: 'searching' });
      let result: Partial<ImportRow> = { state: 'failed' };
      for (let attempt = 0; attempt < 2 && !signal.aborted; attempt++) {
        try {
          result = await findSong(rows[i].wanted);
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 900));
        }
      }
      if (!signal.aborted) onChange(i, result);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
}
