/**
 * Stage: full-screen synced lyrics over a blurred, slowly drifting artwork
 * backdrop. The active line grows and sharpens while the others shrink and
 * blur, and the list glides to it on a spring. With word-synced lyrics each
 * word fills in as it's sung. Controls fade out after 3 s without input.
 *
 * Timing uses the same LyricClock as the lyrics panel, so the words don't
 * jitter when position readings arrive late.
 */
import React, { useEffect, useState } from 'react';
import type { PlayerStyleProps } from '../base/types';
import { formatTime } from '../base/types';
import { ExpressiveButton } from '../base/ExpressiveButton';
import { WavyBar } from '../base/WavyProgress';
import { ArtistLink } from '../base/ArtistLink';
import { ensureStyles } from '../base/ensureStyles';
import { useLivePlayback } from '../base/useLivePlayback';
import { usePlayerStore } from '../../../store/playerStore';
import { LyricsView } from '../../lyrics/LyricsView';
import { useLyricExtras, useLyricsExtras } from '../../../lyrics/extras';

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
.ots-lyrics { position: relative; flex: 1 1 auto; min-width: 0; }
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
.ots-body[data-aside='true'] { padding-right: 24px; gap: 32px; }
.ots-body[data-aside='true'] .ots-side { display: none; }
.ots-aside {
  flex: 0 0 min(420px, 36vw); min-width: 0; min-height: 0; margin: 8px 0 112px;
  display: flex; flex-direction: column; padding: 16px; border-radius: 28px;
  background: color-mix(in srgb, var(--md-sys-color-surface-container-high) 84%, transparent);
  backdrop-filter: blur(24px) saturate(150%); color: var(--md-sys-color-on-surface);
  box-shadow: 0 16px 48px rgba(0,0,0,0.35);
  animation: otsAsideIn 412ms var(--m3-spring-spatial-default) both;
}
@keyframes otsAsideIn { from { opacity: 0; transform: translateX(24px); } to { opacity: 1; transform: none; } }
@media (max-width: 1000px) { .ots-side { display: none; } .ots-body { padding: 0 24px; } }
@media (prefers-reduced-motion: reduce) { .ots-backdrop img { animation: otsFade 1ms both; } }
html[data-reduce-motion='true'] .ots-backdrop img { animation: otsFade 1ms both; }
`;

export interface StagePlayerProps extends PlayerStyleProps {
  /** The queue or specs panel, shown as a column beside the lyrics. */
  aside?: React.ReactNode;
}

export const StagePlayer: React.FC<StagePlayerProps> = ({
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
  onOpenQueue,
  aside
}) => {
  ensureStyles('ots-stage', CSS);
  const { getProgress, getLevel, reduceMotion } = useLivePlayback();
  const lyricsData = usePlayerStore((s) => s.lyricsData);
  const isLyricsLoading = usePlayerStore((s) => s.isLyricsLoading);
  const [idle, setIdle] = useState(false);
  const [showArt, setShowArt] = useState(false);
  const extras = useLyricExtras();
  const translateOn = useLyricsExtras((s) => s.translate);
  const romanizeOn = useLyricsExtras((s) => s.romanize);
  const setExtras = useLyricsExtras((s) => s.set);
  const lines = lyricsData?.lines ?? [];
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

  const hasLyrics = lines.length > 0 && !showArt;

  return (
    <div className="ots" data-idle={idle && isPlaying}>
      <div className="ots-backdrop" aria-hidden>
        <img key={track.id} src={artUrl} alt="" referrerPolicy="no-referrer" draggable={false} />
      </div>
      <div className="ots-scrim" aria-hidden />

      <div className="ots-body" data-aside={Boolean(aside)}>
        {hasLyrics ? (
          <>
            <div className="ots-side">
              <img src={artUrl} alt="" referrerPolicy="no-referrer" draggable={false} />
              <div className="ots-side-title">{track.title}</div>
              <div className="ots-side-artist"><ArtistLink track={track} /></div>
            </div>
            <div className="ots-lyrics">
              <LyricsView
                variant="stage"
                translations={translateOn ? extras.translations : null}
                romanizations={romanizeOn ? extras.romanizations : null}
              />
            </div>
          </>
        ) : (
          <div className="ots-empty">
            <img src={artUrl} alt="" referrerPolicy="no-referrer" draggable={false} />
            <div className="ots-side-title" style={{ fontSize: 40 }}>
              {track.title}
            </div>
            <div className="ots-side-artist" style={{ fontSize: 18 }}>
              <ArtistLink track={track} />
            </div>
            {!showArt && (
              <div style={{ fontSize: 13, opacity: 0.6 }}>
                {isLyricsLoading ? 'Looking for lyrics…' : 'No lyrics for this song'}
              </div>
            )}
          </div>
        )}
        {aside && <aside className="ots-aside">{aside}</aside>}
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
        {extras.canRomanize && (
          <ExpressiveButton
            icon="record_voice_over"
            label={romanizeOn ? 'Hide pronunciation' : 'Show pronunciation'}
            selected={romanizeOn}
            size={40}
            onClick={() => setExtras({ romanize: !romanizeOn })}
            disabled={lines.length === 0}
          />
        )}
        <ExpressiveButton
          icon="translate"
          label={translateOn ? 'Hide translation' : 'Show translation'}
          selected={translateOn}
          size={40}
          onClick={() => setExtras({ translate: !translateOn })}
          disabled={lines.length === 0}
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
