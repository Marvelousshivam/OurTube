/**
 * Lyric display preferences shared by the lyrics panel and the Stage player
 * (translation, pronunciation, text size), and a hook that fetches the
 * translated / romanized lines for the current song when they're switched on.
 */
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { usePlayerStore } from '../store/playerStore';
import { needsRomanization, preferredTranslationLang, romanizeLines, setPreferredTranslationLang, translateLines } from './translate';

interface ExtrasState {
  translate: boolean;
  romanize: boolean;
  /** Text size multiplier for the lyrics panel (0.8 - 1.5). */
  fontScale: number;
  /** Language to translate into. */
  lang: string;
  setLang: (lang: string) => void;
  set: (patch: Partial<Pick<ExtrasState, 'translate' | 'romanize' | 'fontScale'>>) => void;
}

const KEY = 'ourtube_lyrics_extras_v1';

function load(): Pick<ExtrasState, 'translate' | 'romanize' | 'fontScale'> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    return {
      translate: raw.translate === true,
      romanize: raw.romanize === true,
      fontScale: typeof raw.fontScale === 'number' ? Math.min(1.5, Math.max(0.8, raw.fontScale)) : 1
    };
  } catch {
    return { translate: false, romanize: false, fontScale: 1 };
  }
}

export const useLyricsExtras = create<ExtrasState>((set, get) => ({
  ...load(),
  lang: preferredTranslationLang(),
  setLang: (lang) => {
    setPreferredTranslationLang(lang);
    set({ lang });
  },
  set: (patch) => {
    set(patch);
    const { translate, romanize, fontScale } = get();
    try {
      localStorage.setItem(KEY, JSON.stringify({ translate, romanize, fontScale }));
    } catch {
      /* ignore */
    }
  }
}));

export interface LyricExtras {
  translations: string[] | null;
  romanizations: string[] | null;
  /** The lyrics are in a non-Latin script. */
  canRomanize: boolean;
  /** The lyrics are already in the translation language. */
  sameLanguage: boolean;
  loading: boolean;
  error: string | null;
}

/** Translated and romanized lines for the current lyrics, when switched on. */
export function useLyricExtras(): LyricExtras {
  const lyricsData = usePlayerStore((s) => s.lyricsData);
  const trackId = usePlayerStore((s) => s.currentTrack?.id);
  const translate = useLyricsExtras((s) => s.translate);
  const romanize = useLyricsExtras((s) => s.romanize);
  const target = useLyricsExtras((s) => s.lang);
  const [state, setState] = useState<LyricExtras>({
    translations: null,
    romanizations: null,
    canRomanize: false,
    sameLanguage: false,
    loading: false,
    error: null
  });

  const lines = lyricsData?.lines.map((l) => l.text) ?? [];
  const songKey = `${trackId}|${lyricsData?.provider}|${lyricsData?.sourceId ?? ''}|${lines.length}`;

  useEffect(() => {
    let cancelled = false;
    const text = lyricsData?.lines.map((l) => l.text) ?? [];
    const canRomanize = text.length > 0 && needsRomanization(text);
    setState({ translations: null, romanizations: null, canRomanize, sameLanguage: false, loading: false, error: null });
    if (!text.length || (!translate && !(romanize && canRomanize))) return;

    setState((s) => ({ ...s, loading: true }));
    const jobs: Promise<void>[] = [];
    if (translate) {
      jobs.push(
        translateLines(songKey, text, target).then((r) => {
          if (cancelled) return;
          const same = !!r.sourceLang && r.sourceLang.split('-')[0] === target.split('-')[0];
          setState((s) => ({ ...s, translations: same ? null : r.lines, sameLanguage: same }));
        })
      );
    }
    if (romanize && canRomanize) {
      jobs.push(
        romanizeLines(songKey, text).then((r) => {
          if (!cancelled) setState((s) => ({ ...s, romanizations: r.lines }));
        })
      );
    }
    Promise.all(jobs)
      .catch(() => {
        if (!cancelled) setState((s) => ({ ...s, error: "Couldn't reach the translation service" }));
      })
      .finally(() => {
        if (!cancelled) setState((s) => ({ ...s, loading: false }));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [songKey, translate, romanize, target]);

  return state;
}
