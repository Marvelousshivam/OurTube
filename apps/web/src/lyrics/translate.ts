/**
 * Line-by-line translation and romanization (pronunciation) of lyrics,
 * through Google Translate's public endpoint (the same one the am-lyrics
 * component used). Lines are sent in batches joined by newlines and split
 * back; results are cached per song.
 *
 * Requests go straight from the page; if that's refused, they go through the
 * lyrics proxy (the desktop app's Rust fetcher or the web /api proxy).
 */
import { lyricsGet } from './http';

const ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
const BATCH_CHARS = 1400;

export interface LineResult {
  lines: string[];
  /** Language Google detected for the lyrics (e.g. "hi"). */
  sourceLang: string | null;
}

const cache = new Map<string, Promise<LineResult>>();

/** True when the text uses a non-Latin script, so romanization would help. */
export function needsRomanization(lines: string[]): boolean {
  const text = lines.join(' ');
  // Any letter outside Latin / Latin-1 / Latin Extended.
  return /[^\u0000-\u024F\u1E00-\u1EFF\s\d\p{P}\p{S}]/u.test(text);
}

/** The user's language for translations ("en" from "en-GB"). */
export function preferredTranslationLang(): string {
  try {
    const saved = localStorage.getItem('ourtube_lyrics_translate_lang');
    if (saved) return saved;
  } catch {
    /* ignore */
  }
  const nav = typeof navigator !== 'undefined' ? navigator.language : 'en';
  return (nav || 'en').split('-')[0].toLowerCase();
}

export function setPreferredTranslationLang(lang: string): void {
  try {
    localStorage.setItem('ourtube_lyrics_translate_lang', lang);
  } catch {
    /* ignore */
  }
}

async function getJson(url: string): Promise<unknown> {
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 7000);
    try {
      const res = await fetch(url, { signal: controller.signal, referrerPolicy: 'no-referrer' });
      if (res.ok) return await res.json();
    } finally {
      window.clearTimeout(timer);
    }
  } catch {
    /* blocked or offline: try the proxy */
  }
  const text = await lyricsGet(url, { route: 'extension' });
  if (!text) throw new Error('Translation service unavailable');
  return JSON.parse(text);
}

/** Splits non-empty lines into batches that keep each request URL short. */
function batches(lines: string[]): { idx: number[]; text: string[] }[] {
  const out: { idx: number[]; text: string[] }[] = [];
  let cur = { idx: [] as number[], text: [] as string[] };
  let size = 0;
  lines.forEach((line, i) => {
    const t = line.trim();
    if (!t) return;
    if (size + t.length > BATCH_CHARS && cur.text.length) {
      out.push(cur);
      cur = { idx: [], text: [] };
      size = 0;
    }
    cur.idx.push(i);
    cur.text.push(t);
    size += t.length + 1;
  });
  if (cur.text.length) out.push(cur);
  return out;
}

type Segment = [string | null, string | null, unknown, string | null, ...unknown[]];

async function run(lines: string[], mode: 'translate' | 'romanize', target: string): Promise<LineResult> {
  const result = lines.map(() => '');
  let sourceLang: string | null = null;
  for (const batch of batches(lines)) {
    const params = new URLSearchParams({ client: 'gtx', sl: 'auto', tl: mode === 'translate' ? target : 'en', q: batch.text.join('\n') });
    const url = `${ENDPOINT}?${params}&dt=${mode === 'translate' ? 't' : 'rm'}`;
    const data = (await getJson(url)) as [Segment[] | null, unknown, string?];
    if (typeof data?.[2] === 'string') sourceLang = data[2];
    const segments = data?.[0] ?? [];
    let joined = '';
    if (mode === 'translate') {
      joined = segments.map((seg) => (typeof seg?.[0] === 'string' ? seg[0] : '')).join('');
    } else {
      // The transliteration of the source sits at index 3 of a segment.
      joined = segments.map((seg) => (typeof seg?.[3] === 'string' ? seg[3] : '')).join('');
    }
    const parts = joined.split('\n').map((p) => p.trim());
    if (parts.length === batch.text.length) {
      batch.idx.forEach((lineIdx, k) => (result[lineIdx] = parts[k]));
    } else if (parts.length > 0) {
      // Google merged or split lines: fall back to one request per line.
      for (let k = 0; k < batch.text.length; k++) {
        const single = await run([batch.text[k]], mode, target);
        result[batch.idx[k]] = single.lines[0] ?? '';
      }
    }
  }
  return { lines: result, sourceLang };
}

function cached(key: string, make: () => Promise<LineResult>): Promise<LineResult> {
  const hit = cache.get(key);
  if (hit) return hit;
  const p = make().catch((err) => {
    cache.delete(key);
    throw err;
  });
  cache.set(key, p);
  if (cache.size > 60) cache.delete(cache.keys().next().value!);
  return p;
}

export function translateLines(songKey: string, lines: string[], target = preferredTranslationLang()): Promise<LineResult> {
  return cached(`t|${target}|${songKey}`, () => run(lines, 'translate', target));
}

export function romanizeLines(songKey: string, lines: string[]): Promise<LineResult> {
  return cached(`r|${songKey}`, () => run(lines, 'romanize', 'en'));
}

export const TRANSLATION_LANGUAGES: { code: string; name: string }[] = [
  { code: 'en', name: 'English' },
  { code: 'hi', name: 'Hindi' },
  { code: 'es', name: 'Spanish' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'zh-CN', name: 'Chinese' },
  { code: 'ar', name: 'Arabic' },
  { code: 'ru', name: 'Russian' },
  { code: 'id', name: 'Indonesian' }
];
