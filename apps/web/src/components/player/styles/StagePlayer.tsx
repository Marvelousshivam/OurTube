/**
 * Stage: full-screen synced lyrics over a blurred, slowly drifting artwork
 * backdrop. The active line grows and sharpens while the others shrink and
 * blur, and the list glides to it on a spring. With word-synced lyrics each
 * word fills in as it's sung. Controls fade out after 3 s without input.
 *
 * Timing uses the same LyricClock as the lyrics panel, so the words don't
 * jitter when position readings arrive late.
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PlayerStyleProps } from '../base/types';
import { formatTime } from '../base/types';
import { ExpressiveButton } from '../base/ExpressiveButton';
import { WavyBar } from '../base/WavyProgress';
import { ensureStyles } from '../base/ensureStyles';
import { useLivePlayback } from '../base/useLivePlayback';
import { usePlayerStore } from '../../../store/playerStore';
import { LyricClock } from '../../../lyrics/clock';
import { getLivePlayheadSnapshot } from '../../../hooks/useSmoothPlayhead';
import type { LyricsLine } from '../../../types';

const IDLE_MS = 3000;

const CSS = `
.ots { position: fixed; inset: 0; z-index: 0; overflow: hidden; color: #fff; background: #000; }
.ots[data-idle='true'] { cursor: none; }
.ots-backdrop { position: absolute; inset: -12%; pointer-events: none; }
.ots-backdrop img {
  width: 100%; height: 100%; object-fit: cover;
  filter: blur(64px) saturate(1.4) brightness(0.5);
  transform: scale(1.25);
  animation: otsDrift 48s ease-in-out infinite alternate, otsFade 900ms ease both;
}
@keyframes otsDrift {
  0% { transform: scale(1.25) translate3d(0, 0, 0) rotate(0deg); }
  50% { transform: scale(1.4) translate3d(-4%, 3%, 0) rotate(6deg); }
  100% { transform: scale(1.3) translate3d(3%, -3%, 0) rotate(-4deg); }
}
@keyframes otsFade { from { opacity: 0; } to { opacity: 1; } }
.ots-scrim { position: absolute; inset: 0; pointer-events: none;
  background: radial-gradient(120% 90% at 30% 40%, rgba(0,0,0,0.12) 0%, rgba(0,0,0,0.42) 70%), linear-gradient(180deg, rgba(0,0,0,0.4), rgba(0,0,0,0.08) 22%, rgba(0,0,0,0.08) 70%, rgba(0,0,0,0.6)); }
.ots-body { position: absolute; inset: 72px 0 0 0; display: flex; gap: 56px; padding: 0 6vw; }
.ots-side { flex: 0 0 auto; width: min(26vw, 320px); align-self: center; display: flex; flex-direction: column; gap: 14px;
  transition: opacity 412ms var(--m3-spring-effects-slow), transform 567ms var(--m3-spring-spatial-slow); }
.ots-side img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 28px; box-shadow: 0 24px 60px rgba(0,0,0,0.45); }
.ots-side-title { font-family: var(--font-display); font-stretch: var(--font-display-stretch, 100%); font-weight: var(--font-display-weight, 800); font-size: 26px; line-height: 1.1; }
.ots-side-artist { font-size: 15px; font-weight: 600; opacity: 0.75; }
.ots-lyrics { position: relative; flex: 1 1 auto; min-width: 0; overflow: hidden;
  mask-image: linear-gradient(180deg, transparent 0, #000 16%, #000 76%, transparent 100%); }
.ots-list { position: absolute; left: 0; right: 0; top: 0; padding: 0 0 50vh; will-change: transform;
  transition: transform 567ms var(--m3-spring-spatial-slow); }
.ots-list[data-static='true'] { position: static; padding: 30vh 0 40vh; overflow-y: auto; height: 100%; scrollbar-width: none; }
.ots-line {
  display: block; width: 100%; text-align: left; background: none; border: 0; padding: 10px 0; margin: 0; cursor: pointer;
  color: inherit; font-family: var(--font-display); font-stretch: var(--font-display-stretch, 100%);
  font-weight: var(--font-display-weight, 800); font-size: clamp(26px, 3.4vw, 46px); line-height: 1.18; letter-spacing: -0.01em;
  transform-origin: left center; opacity: 0.4; text-shadow: 0 2px 18px rgba(0,0,0,0.25); transform: scale(0.9); filter: blur(var(--ots-blur, 0px));
  transition: transform 412ms var(--m3-spring-spatial-default), opacity 299ms var(--m3-spring-effects-slow), filter 299ms var(--m3-spring-effects-slow);
}
.ots-line:hover { opacity: 0.6; }
.ots-line[data-active='true'] { opacity: 1; transform: scale(1); filter: none; }
.ots-line[data-past='true'] { opacity: 0.28; }
.ots-line[data-blank='true'] { font-size: clamp(18px, 2vw, 28px); }
.ots-word { --p: 0; background: linear-gradient(90deg, #fff calc(var(--p) * 100%), rgba(255,255,255,0.38) calc(var(--p) * 100% + 0.5%)); -webkit-background-clip: text; background-clip: text; color: transparent; }
.ots-line[data-active='false'] .ots-word { background: none; color: inherit; }
.ots-empty { margin: auto; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 16px; }
.ots-empty img { width: min(42vh, 420px); aspect-ratio: 1; object-fit: cover; border-radius: 36px; box-shadow: 0 30px 80px rgba(0,0,0,0.5); }
.ots-bar {
  position: absolute; left: 50%; bottom: 22px; transform: translateX(-50%); width: min(980px, calc(100% - 48px));
  display: flex; align-items: center; gap: 14px; padding: 10px 16px; border-radius: 28px;
  background: color-mix(in srgb, var(--md-sys-color-surface-container-high) 72%, transparent);
  backdrop-filter: blur(24px) saturate(160%); color: var(--md-sys-color-on-surface);
  box-shadow: 0 12px 40px rgba(0,0,0,0.35);
  transition: opacity 412ms var(--m3-spring-effects-slow), transform 567ms var(--m3-spring-spatial-slow);
}
.ots[data-idle='true'] .ots-bar { opacity: 0; transform: translate(-50%, 24px); pointer-events: none; }
.ots-time { font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums; opacity: 0.8; white-space: nowrap; }
@media (max-width: 1000px) { .ots-side { display: none; } .ots-body { padding: 0 24px; } }
@media (prefers-reduced-motion: reduce) { .ots-backdrop img { animation: otsFade 1ms both; } }
html[data-reduce-motion='true'] .ots-backdrop img { animation: otsFade 1ms both; }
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

export const StagePlayer: React.FC<PlayerStyleProps> = ({
  track,
  isPlaying,
  currentTime,
  duration,
  isLiked,
  queueCount,
  onTogglePlay,
  onSeek,
  onNext,
  onPrev,
  onToggleLike,
  onOpenQueue
}) => {
  ensureStyles('ots-stage', CSS);
  const { getProgress, getLevel, reduceMotion } = useLivePlayback();
  const lyricsData = usePlayerStore((s) => s.lyricsData);
  const isLyricsLoading = usePlayerStore((s) => s.isLyricsLoading);
  const offsetMs = usePlayerStore((s) => s.lyricsTimingOffsetMs);
  const seekNonce = usePlayerStore((s) => s.seekTarget?.nonce);
  const isBuffering = usePlayerStore((s) => s.isBuffering);
  const [idle, setIdle] = useState(false);
  const [showArt, setShowArt] = useState(false);
  const [active, setActive] = useState(-1);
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
  const total = duration || track.duration || 0;
  const artUrl = track.highResThumbnailUrl || track.thumbnailUrl;

  // Controls fade after a few seconds without the pointer or keyboard.
  useEffect(() => {
    let timer = window.setTimeout(() => setIdle(true), IDLE_MS);
    const wake = () => {
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), IDLE_MS);
    };
    window.addEventListener('pointermove', wake);
    window.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
    };
  }, []);

  // A seek anywhere is a jump the clock must take at once.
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
    clockRef.current.hold(0, performance.now());
  }, [track.id, lyricsData]);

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
            const start = w.time * 1000;
            const next = words[i + 1]?.time;
            const len = (w.duration ?? (next !== undefined ? next - w.time : 0.35)) * 1000;
            const p = Math.min(1, Math.max(0, (ms - start) / Math.max(60, len)));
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

  // Glide the list so the active line sits a little above the middle.
  const place = useCallback(() => {
    const list = listRef.current;
    const view = viewRef.current;
    if (!list || !view || !synced) return;
    const line = lineRefs.current[Math.max(0, activeRef.current)];
    const center = line ? line.offsetTop + line.offsetHeight / 2 : 0;
    list.style.transform = `translate3d(0, ${Math.round(view.clientHeight * 0.4 - center)}px, 0)`;
  }, [synced]);

  useLayoutEffect(place, [active, place, lines.length, showArt]);
  useEffect(() => {
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [place]);

  const seekToLine = (line: LyricsLine) => {
    jumpRef.current += 1;
    onSeek(Math.max(0, line.time - offsetMs / 1000));
  };

  const hasLyrics = lines.length > 0 && !showArt;

  return (
    <div className="ots" data-idle={idle && isPlaying}>
      <div className="ots-backdrop" aria-hidden>
        <img key={track.id} src={artUrl} alt="" referrerPolicy="no-referrer" draggable={false} />
      </div>
      <div className="ots-scrim" aria-hidden />

      <div className="ots-body">
        {hasLyrics ? (
          <>
            <div className="ots-side">
              <img src={artUrl} alt="" referrerPolicy="no-referrer" draggable={false} />
              <div className="ots-side-title">{track.title}</div>
              <div className="ots-side-artist">{track.artist}</div>
            </div>
            <div className="ots-lyrics" ref={viewRef}>
              <div className="ots-list" ref={listRef} data-static={!synced}>
                {lines.map((line, i) => {
                  const distance = active < 0 ? 2 : Math.abs(i - active);
                  const blank = !line.text.trim();
                  return (
                    <button
                      key={`${i}-${line.time}`}
                      ref={(el) => {
                        lineRefs.current[i] = el;
                      }}
                      type="button"
                      className="ots-line"
                      data-active={synced ? i === active : true}
                      data-past={synced && i < active}
                      data-blank={blank}
                      onClick={() => synced && seekToLine(line)}
                      style={{ ['--ots-blur' as string]: synced && !reduceMotion ? `${Math.min(3, distance) * 0.9}px` : '0px' }}
                    >
                      {blank ? '♪' : wordSynced && line.words?.length ? (
                        line.words.map((w, wi) => (
                          <span
                            key={wi}
                            className="ots-word"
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
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <div className="ots-empty">
            <img src={artUrl} alt="" referrerPolicy="no-referrer" draggable={false} />
            <div className="ots-side-title" style={{ fontSize: 40 }}>
              {track.title}
            </div>
            <div className="ots-side-artist" style={{ fontSize: 18 }}>
              {track.artist}
            </div>
            {!showArt && (
              <div style={{ fontSize: 13, opacity: 0.6 }}>
                {isLyricsLoading ? 'Looking for lyrics…' : 'No lyrics for this song'}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="ots-bar" role="toolbar" aria-label="Player controls">
        <ExpressiveButton icon="skip_previous" label="Previous" variant="text" size={44} onClick={onPrev} />
        <ExpressiveButton
          icon={isPlaying ? 'pause' : 'play_arrow'}
          label={isPlaying ? 'Pause' : 'Play'}
          variant="filled"
          selected={isPlaying}
          size={52}
          width={isPlaying ? 68 : 52}
          onClick={onTogglePlay}
        />
        <ExpressiveButton icon="skip_next" label="Next" variant="text" size={44} onClick={onNext} />
        <span className="ots-time">{formatTime(currentTime)}</span>
        <div style={{ flex: 1, minWidth: 80 }}>
          <WavyBar
            isPlaying={isPlaying}
            reduceMotion={reduceMotion}
            getProgress={getProgress}
            getLevel={getLevel}
            onSeekFraction={total > 0 ? (f) => onSeek(f * total) : undefined}
            redrawKey={Math.round(currentTime)}
            height={22}
          />
        </div>
        <span className="ots-time">{formatTime(total)}</span>
        <ExpressiveButton
          icon="favorite"
          label={isLiked ? 'Remove like' : 'Like'}
          selected={isLiked}
          size={40}
          onClick={onToggleLike}
        />
        <ExpressiveButton
          icon={showArt ? 'lyrics' : 'image'}
          label={showArt ? 'Show lyrics' : 'Show artwork'}
          size={40}
          onClick={() => setShowArt((v) => !v)}
          disabled={lines.length === 0}
        />
        <ExpressiveButton
          icon="queue_music"
          label={queueCount ? `Up next (${queueCount})` : 'Up next'}
          size={40}
          onClick={onOpenQueue}
        />
      </div>
    </div>
  );
};
