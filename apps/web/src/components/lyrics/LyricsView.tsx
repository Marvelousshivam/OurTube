/**
 * Synced lyrics, shared by the lyrics panel and the Stage player.
 *
 * The active line grows and sharpens while the others shrink and blur, and
 * the list glides to it on a spring. With word-synced lyrics each word fills
 * in as it's sung. Translation and pronunciation show under each line when
 * switched on. In selection mode, clicking lines picks them (for the lyric
 * card) instead of seeking.
 *
 * Timing uses LyricClock, which is steered by the playhead instead of being
 * set by it, so the words don't jitter when position readings arrive late.
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { usePlayerStore } from '../../store/playerStore';
import { LyricClock } from '../../lyrics/clock';
import { getLivePlayheadSnapshot } from '../../hooks/useSmoothPlayhead';
import { useSettingsStore } from '../../store/settingsStore';
import type { LyricsLine } from '../../types';
import { ensureStyles } from '../player/base/ensureStyles';

const CSS = `
.otl { position: relative; height: 100%; min-height: 0; overflow: hidden; --otl-on: var(--md-sys-color-on-surface); --otl-dim: color-mix(in srgb, var(--otl-on) 40%, transparent);
  mask-image: linear-gradient(180deg, transparent 0, #000 14%, #000 78%, transparent 100%); }
.otl[data-variant='stage'] { --otl-on: #fff; --otl-dim: rgba(255,255,255,0.4); }
.otl-list { position: absolute; left: 0; right: 0; top: 0; padding: 0 4px 50vh; will-change: transform; transition: transform 567ms var(--m3-spring-spatial-slow); }
.otl-list[data-static='true'] { position: static; padding: 24vh 4px 40vh; overflow-y: auto; height: 100%; scrollbar-width: thin; transition: none; }
.otl-line {
  display: block; width: 100%; text-align: left; background: none; border: 0; margin: 0; cursor: pointer; border-radius: 16px;
  color: var(--otl-on); font-family: var(--font-display); font-stretch: var(--font-display-stretch, 100%);
  font-weight: var(--font-display-weight, 800); letter-spacing: -0.01em; line-height: 1.2;
  transform-origin: left center; opacity: 0.4; transform: scale(0.9); filter: blur(var(--otl-blur, 0px));
  transition: transform 412ms var(--m3-spring-spatial-default), opacity 299ms var(--m3-spring-effects-slow), filter 299ms var(--m3-spring-effects-slow), background-color 150ms ease;
}
.otl[data-variant='panel'] .otl-line { font-size: calc(26px * var(--otl-scale, 1)); padding: 8px 10px; }
.otl[data-variant='stage'] .otl-line { font-size: clamp(26px, 3.4vw, 46px); padding: 10px 0; text-shadow: 0 2px 18px rgba(0,0,0,0.25); }
.otl-line:hover { opacity: 0.7; }
.otl[data-variant='panel'] .otl-line:hover { background: color-mix(in srgb, var(--otl-on) 6%, transparent); }
.otl-line[data-active='true'] { opacity: 1; transform: scale(1); filter: none; }
.otl-line[data-past='true'] { opacity: 0.28; }
.otl-line[data-blank='true'] .otl-main { font-size: 0.7em; }
.otl-line[data-selected='true'] { opacity: 1; filter: none; transform: scale(0.96); background: color-mix(in srgb, var(--md-sys-color-primary) 22%, transparent); box-shadow: inset 0 0 0 2px var(--md-sys-color-primary); }
.otl[data-selecting='true'] .otl-line { transform: scale(0.96); filter: none; }
.otl[data-selecting='true'] .otl-line:not([data-selected='true']) { opacity: 0.55; }
.otl-sub { display: block; font-family: var(--font-sans); font-stretch: 100%; font-weight: 600; letter-spacing: 0; line-height: 1.35; margin-top: 4px; font-size: 0.5em; opacity: 0.78; }
.otl-sub[data-kind='translation'] { font-style: italic; }
.otl-word { --p: 0; background: linear-gradient(90deg, var(--otl-on) calc(var(--p) * 100%), var(--otl-dim) calc(var(--p) * 100% + 0.5%)); -webkit-background-clip: text; background-clip: text; color: transparent; }
.otl-line[data-active='false'] .otl-word { background: none; color: inherit; }
`;

function activeIndexAt(lines: LyricsLine[], ms: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time * 1000 <= ms) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

export interface LyricsViewProps {
  variant: 'panel' | 'stage';
  /** Text size multiplier (panel). */
  fontScale?: number;
  translations?: string[] | null;
  romanizations?: string[] | null;
  selecting?: boolean;
  selected?: ReadonlySet<number>;
  onToggleSelect?: (index: number) => void;
  /** Where the active line sits, as a fraction of the height. */
  anchor?: number;
}

export const LyricsView: React.FC<LyricsViewProps> = ({
  variant,
  fontScale = 1,
  translations,
  romanizations,
  selecting = false,
  selected,
  onToggleSelect,
  anchor = 0.4
}) => {
  ensureStyles('otl-lyrics', CSS);
  const lyricsData = usePlayerStore((s) => s.lyricsData);
  const trackId = usePlayerStore((s) => s.currentTrack?.id);
  const offsetMs = usePlayerStore((s) => s.lyricsTimingOffsetMs);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isBuffering = usePlayerStore((s) => s.isBuffering);
  const seekNonce = usePlayerStore((s) => s.seekTarget?.nonce);
  const reduceMotion = useSettingsStore((s) => s.reduceMotion);
  const [active, setActive] = useState(-1);
  // Scrolling by hand (wheel, touch) or picking lines frees the list from the
  // song for a moment; it glides back 4 s after the last scroll.
  const [browsing, setBrowsing] = useState(false);
  const browseTimer = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const wordRefs = useRef<Map<number, (HTMLSpanElement | null)[]>>(new Map());
  const clockRef = useRef(new LyricClock(0));
  const jumpRef = useRef(0);
  const activeRef = useRef(-1);

  const lines = lyricsData?.lines ?? [];
  const synced = Boolean(lyricsData?.synced) && lines.length > 0;
  const wordSynced = synced && Boolean(lyricsData?.wordSynced);
  const free = !synced || browsing || selecting;

  useEffect(
    () =>
      usePlayerStore.subscribe((s, prev) => {
        if (s.seekTarget?.nonce !== prev.seekTarget?.nonce) jumpRef.current += 1;
      }),
    []
  );

  useEffect(() => {
    activeRef.current = -1;
    setActive(-1);
    jumpRef.current += 1;
    wordRefs.current = new Map();
    clockRef.current.hold(0, performance.now());
  }, [trackId, lyricsData]);

  // The lyric clock: every frame while playing, steered by the playhead.
  useEffect(() => {
    if (!synced) return;
    const clock = clockRef.current;
    let raf = 0;
    const step = (now: number) => {
      const snap = getLivePlayheadSnapshot(now);
      const reported = Math.max(0, snap.time * 1000 + offsetMs);
      let ms: number;
      if (snap.moving) {
        ms = clock.frame(now, reported, now, jumpRef.current);
      } else {
        clock.hold(reported, now);
        ms = reported;
      }
      const idx = activeIndexAt(lines, ms);
      if (idx !== activeRef.current) {
        activeRef.current = idx;
        setActive(idx);
      }
      if (wordSynced && idx >= 0) {
        const words = lines[idx].words;
        const spans = wordRefs.current.get(idx);
        if (words && spans) {
          for (let i = 0; i < words.length; i++) {
            const w = words[i];
            const next = words[i + 1]?.time;
            const len = (w.duration ?? (next !== undefined ? next - w.time : 0.35)) * 1000;
            const p = Math.min(1, Math.max(0, (ms - w.time * 1000) / Math.max(60, len)));
            spans[i]?.style.setProperty('--p', p.toFixed(3));
          }
        }
      }
      raf = snap.moving ? requestAnimationFrame(step) : 0;
    };
    raf = requestAnimationFrame(step);
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [synced, wordSynced, lines, offsetMs, isPlaying, isBuffering, seekNonce]);

  // Glide the list so the active line sits at the anchor.
  const place = useCallback(() => {
    const list = listRef.current;
    const view = viewRef.current;
    if (!list || !view) return;
    if (free) {
      list.style.transform = '';
      return;
    }
    const line = lineRefs.current[Math.max(0, activeRef.current)];
    const center = line ? line.offsetTop + line.offsetHeight / 2 : 0;
    list.style.transform = `translate3d(0, ${Math.round(view.clientHeight * anchor - center)}px, 0)`;
  }, [free, anchor]);

  useLayoutEffect(place, [active, place, lines.length, translations, romanizations, fontScale]);

  // Entering free scrolling: keep the active line where it was on screen.
  const wasFree = useRef(free);
  useLayoutEffect(() => {
    const list = listRef.current;
    const view = viewRef.current;
    if (free && !wasFree.current && list && view && synced) {
      const line = lineRefs.current[Math.max(0, activeRef.current)];
      if (line) {
        const top = line.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
        list.scrollTop = Math.max(0, top - view.clientHeight * anchor + line.offsetHeight / 2);
      }
    }
    wasFree.current = free;
  }, [free, synced, anchor]);

  useEffect(() => () => window.clearTimeout(browseTimer.current), []);

  const browse = () => {
    if (!synced) return;
    setBrowsing(true);
    window.clearTimeout(browseTimer.current);
    browseTimer.current = window.setTimeout(() => setBrowsing(false), 4000);
  };

  // Lines rewrap when the column changes width (window resize, panels opening).
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const ro = new ResizeObserver(() => place());
    ro.observe(view);
    return () => ro.disconnect();
  }, [place]);

  const onLine = (line: LyricsLine, i: number) => {
    if (selecting) {
      onToggleSelect?.(i);
      return;
    }
    if (!synced) return;
    jumpRef.current += 1;
    usePlayerStore.getState().seek(Math.max(0, line.time - offsetMs / 1000));
  };

  return (
    <div
      className="otl"
      ref={viewRef}
      data-variant={variant}
      data-selecting={selecting}
      style={{ ['--otl-scale' as string]: fontScale }}
      onWheel={browse}
      onTouchMove={browse}
    >
      <div className="otl-list" ref={listRef} data-static={free} onScroll={browsing ? browse : undefined}>
        {lines.map((line, i) => {
          const blank = !line.text.trim();
          const distance = active < 0 ? 2 : Math.abs(i - active);
          const romanized = romanizations?.[i];
          const translated = translations?.[i];
          return (
            <button
              key={`${i}-${line.time}`}
              ref={(el) => {
                lineRefs.current[i] = el;
              }}
              type="button"
              className="otl-line"
              data-active={synced ? i === active : true}
              data-past={synced && i < active}
              data-blank={blank}
              data-selected={Boolean(selected?.has(i))}
              aria-pressed={selecting ? Boolean(selected?.has(i)) : undefined}
              onClick={() => onLine(line, i)}
              style={{ ['--otl-blur' as string]: synced && !reduceMotion && !selecting ? `${Math.min(3, distance) * (variant === 'stage' ? 0.9 : 0.6)}px` : '0px' }}
            >
              <span className="otl-main">
                {blank ? '♪' : wordSynced && line.words?.length ? (
                  line.words.map((w, wi) => (
                    <span
                      key={wi}
                      className="otl-word"
                      ref={(el) => {
                        const list = wordRefs.current.get(i) ?? [];
                        list[wi] = el;
                        wordRefs.current.set(i, list);
                      }}
                    >
                      {w.word}
                      {/\s$/.test(w.word) || wi === line.words!.length - 1 ? '' : ' '}
                    </span>
                  ))
                ) : (
                  line.text
                )}
              </span>
              {!blank && romanized && romanized !== line.text.trim() && (
                <span className="otl-sub" data-kind="romanization">
                  {romanized}
                </span>
              )}
              {!blank && translated && translated !== line.text.trim() && (
                <span className="otl-sub" data-kind="translation">
                  {translated}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};
