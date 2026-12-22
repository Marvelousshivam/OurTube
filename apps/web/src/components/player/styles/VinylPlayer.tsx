/**
 * Vinyl: the song on a turntable. The cover is the record's label, the record
 * spins up and down like a real platter, and the tonearm travels from the
 * outer groove to the inner one as the song plays. Grab the record and turn
 * it to scrub: one turn is five seconds; let go to jump there.
 */
import React, { useEffect, useRef, useState } from 'react';
import type { PlayerStyleProps } from '../base/types';
import { formatTime } from '../base/types';
import { ExpressiveButton } from '../base/ExpressiveButton';
import { WavyBar } from '../base/WavyProgress';
import { ArtistLink } from '../base/ArtistLink';
import { ensureStyles } from '../base/ensureStyles';
import { useLivePlayback } from '../base/useLivePlayback';
import { sizedArtwork, handleArtworkError } from '../../../api/artworkService';

/** 33⅓ rpm in degrees per second. */
const PLAY_SPEED = 200;
/** Seconds of song per full turn when scrubbing. */
const SECONDS_PER_TURN = 5;
/**
 * Tonearm angles (deg): resting beside the record, outer groove, last groove
 * before the label. Worked out from the deck's layout below (pivot, arm
 * length, platter centre and label size).
 */
const ARM_REST = -16;
const ARM_START = -1;
const ARM_END = 19;

const CSS = `
.otv { width: 100%; height: 100%; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr); align-content: center; justify-items: center; gap: clamp(16px, 3vh, 28px); padding: clamp(12px, 3vh, 32px) 20px; box-sizing: border-box; color: var(--md-sys-color-on-surface); }
.otv[data-wide='true'] { grid-template-columns: minmax(0, 1.15fr) minmax(300px, 0.85fr); align-items: center; gap: clamp(24px, 4vw, 64px); max-width: 1180px; margin: 0 auto; }
.otv-deck { position: relative; width: min(100%, var(--otv-size)); aspect-ratio: 1.08; }
.otv-plinth { position: absolute; inset: 0; border-radius: 36px; background: var(--md-sys-color-surface-container-high); box-shadow: 0 24px 60px var(--md-sys-elevation-shadow, rgba(0,0,0,0.35)), inset 0 1px 0 color-mix(in srgb, white 8%, transparent); }
.otv-platter { position: absolute; left: 5%; top: 7%; width: 86%; aspect-ratio: 1; border-radius: 50%; background: color-mix(in srgb, var(--md-sys-color-on-surface) 14%, var(--md-sys-color-surface-container-highest)); box-shadow: 0 6px 18px rgba(0,0,0,0.35); }
.otv-record { position: absolute; inset: 2.2%; border-radius: 50%; cursor: grab; touch-action: none; outline: none;
  background:
    radial-gradient(circle at 50% 50%, transparent 0 34%, rgba(255,255,255,0.05) 34.4%, transparent 35%),
    repeating-radial-gradient(circle at 50% 50%, #121212 0 1.1px, #1c1c1c 1.6px 2.4px),
    #141414;
  box-shadow: inset 0 0 0 2px rgba(255,255,255,0.04), inset 0 0 30px rgba(0,0,0,0.6); }
.otv-record:active { cursor: grabbing; }
.otv-record:focus-visible { box-shadow: 0 0 0 3px var(--md-sys-color-primary); }
.otv-sheen { position: absolute; inset: 2.2%; border-radius: 50%; pointer-events: none;
  background: conic-gradient(from 30deg, transparent 0 8%, rgba(255,255,255,0.10) 12%, transparent 18% 50%, rgba(255,255,255,0.08) 62%, transparent 68%); mix-blend-mode: screen; }
.otv-label { position: absolute; left: 50%; top: 50%; width: 36%; aspect-ratio: 1; transform: translate(-50%, -50%); border-radius: 50%; overflow: hidden; background: var(--md-sys-color-primary-container); box-shadow: 0 0 0 3px rgba(0,0,0,0.5); }
.otv-label img { width: 100%; height: 100%; object-fit: cover; display: block; pointer-events: none; user-select: none; }
.otv-hole { position: absolute; left: 50%; top: 50%; width: 3.2%; aspect-ratio: 1; transform: translate(-50%, -50%); border-radius: 50%; background: linear-gradient(145deg, #ddd, #777); box-shadow: 0 1px 3px rgba(0,0,0,0.6); pointer-events: none; }
.otv-arm { position: absolute; right: 4%; top: 4%; width: 26%; height: 82%; pointer-events: none; transform-origin: 62% 10%; }
.otv-arm svg { width: 100%; height: 100%; overflow: visible; }
.otv-scrub { position: absolute; left: 50%; bottom: 10%; transform: translateX(-50%); padding: 6px 14px; border-radius: 999px; font: 700 14px/1 var(--font-body, inherit); font-variant-numeric: tabular-nums; background: var(--md-sys-color-inverse-surface); color: var(--md-sys-color-inverse-on-surface); pointer-events: none; }
.otv-side { width: 100%; max-width: 520px; display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.otv-title { margin: 0; font-family: var(--font-display); font-stretch: var(--font-display-stretch, 100%); font-weight: var(--font-display-weight, 800); font-size: clamp(1.5rem, 3.2vw, 2.4rem); line-height: 1.1; letter-spacing: -0.01em; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.otv-artist { margin: 0; font-size: 16px; font-weight: 600; color: var(--md-sys-color-on-surface-variant); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.otv-times { display: flex; justify-content: space-between; font-size: 12.5px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--md-sys-color-on-surface-variant); margin-top: -4px; }
.otv-row { display: flex; align-items: center; justify-content: center; gap: 10px; }
.otv-row.otv-tools { justify-content: space-between; }
`;

/** One frame loop for the platter and the arm; writes transforms directly. */
function useTurntable(opts: {
  isPlaying: boolean;
  reduceMotion: boolean;
  getProgress: () => number;
  recordRef: React.RefObject<HTMLDivElement | null>;
  sheenRef: React.RefObject<HTMLDivElement | null>;
  armRef: React.RefObject<HTMLDivElement | null>;
  draggingRef: React.MutableRefObject<boolean>;
  angleRef: React.MutableRefObject<number>;
}) {
  const { isPlaying, reduceMotion, getProgress, recordRef, sheenRef, armRef, draggingRef, angleRef } = opts;
  const playingRef = useRef(isPlaying);
  playingRef.current = isPlaying;

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let speed = playingRef.current && !reduceMotion ? PLAY_SPEED : 0;
    let arm = ARM_REST;

    const frame = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const target = playingRef.current && !reduceMotion ? PLAY_SPEED : 0;
      // Spin-up is quicker than spin-down, like a belt-driven platter.
      const rate = target > speed ? 3.2 : 2.2;
      speed += (target - speed) * (1 - Math.exp(-rate * dt));
      // Settle exactly: the last few degrees a second would read as drift.
      if (Math.abs(target - speed) < (target === 0 ? 3 : 0.5)) speed = target;
      if (!draggingRef.current) angleRef.current = (angleRef.current + speed * dt) % 360;
      if (recordRef.current) recordRef.current.style.transform = `rotate(${angleRef.current}deg)`;
      if (sheenRef.current) sheenRef.current.style.opacity = String(0.55 + 0.45 * (speed / PLAY_SPEED));

      const p = Math.min(1, Math.max(0, getProgress() || 0));
      const armTarget = ARM_START + (ARM_END - ARM_START) * p;
      arm += (armTarget - arm) * (reduceMotion ? 1 : 1 - Math.exp(-6 * dt));
      if (armRef.current) armRef.current.style.transform = `rotate(${arm}deg)`;
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [reduceMotion, getProgress, recordRef, sheenRef, armRef, draggingRef, angleRef]);
}

const Tonearm: React.FC = () => (
  <svg viewBox="0 0 100 300" aria-hidden="true">
    {/* pivot base */}
    <circle cx="62" cy="30" r="22" fill="var(--md-sys-color-surface-container-highest)" />
    <circle cx="62" cy="30" r="12" fill="var(--md-sys-color-outline)" />
    {/* counterweight */}
    <rect x="52" y="-6" width="20" height="18" rx="5" fill="var(--md-sys-color-outline)" />
    {/* arm */}
    <path d="M62 30 L62 210 Q62 236 40 252" stroke="var(--md-sys-color-on-surface-variant)" strokeWidth="6" fill="none" strokeLinecap="round" />
    {/* headshell */}
    <rect x="18" y="244" width="30" height="40" rx="6" transform="rotate(32 33 264)" fill="var(--md-sys-color-primary)" />
  </svg>
);

export const VinylPlayer: React.FC<PlayerStyleProps> = ({
  track,
  isPlaying,
  currentTime,
  duration,
  isLiked,
  isWideScreen,
  repeatMode,
  isShuffled,
  onTogglePlay,
  onSeek,
  onNext,
  onPrev,
  onToggleLike,
  onToggleRepeat,
  onToggleShuffle,
  onOpenLyrics,
  onOpenQueue
}) => {
  ensureStyles('otv-vinyl', CSS);
  const { getProgress, getLevel, reduceMotion } = useLivePlayback();
  const recordRef = useRef<HTMLDivElement>(null);
  const sheenRef = useRef<HTMLDivElement>(null);
  const armRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const angleRef = useRef(0);
  const dragRef = useRef<{ lastAngle: number; turned: number; startTime: number } | null>(null);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const total = duration || track.duration || 0;

  useTurntable({ isPlaying, reduceMotion, getProgress, recordRef, sheenRef, armRef, draggingRef, angleRef });

  const pointerAngle = (e: React.PointerEvent) => {
    const rect = recordRef.current!.parentElement!.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    return (Math.atan2(e.clientY - cy, e.clientX - cx) * 180) / Math.PI;
  };

  const clampTime = (t: number) => Math.max(0, total ? Math.min(total - 0.5, t) : t);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    dragRef.current = { lastAngle: pointerAngle(e), turned: 0, startTime: currentTime };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const a = pointerAngle(e);
    let delta = a - d.lastAngle;
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    d.lastAngle = a;
    d.turned += delta;
    angleRef.current = (angleRef.current + delta + 360) % 360;
    if (Math.abs(d.turned) > 4) setScrubTime(clampTime(d.startTime + (d.turned / 360) * SECONDS_PER_TURN));
  };
  const endDrag = () => {
    const d = dragRef.current;
    dragRef.current = null;
    draggingRef.current = false;
    if (d && Math.abs(d.turned) > 4) onSeek(clampTime(d.startTime + (d.turned / 360) * SECONDS_PER_TURN));
    else if (d) onTogglePlay(); // a tap on the record plays or pauses
    setScrubTime(null);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onSeek(clampTime(currentTime + (e.key === 'ArrowRight' ? 5 : -5)));
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      onTogglePlay();
    }
  };

  const art = sizedArtwork(track.highResThumbnailUrl || track.thumbnailUrl, 544);
  const wide = Boolean(isWideScreen);

  return (
    <div className="otv" data-wide={wide} style={{ '--otv-size': wide ? 'min(560px, 70vh)' : 'min(420px, 48vh)' } as React.CSSProperties}>
      <div className="otv-deck">
        <div className="otv-plinth" />
        <div className="otv-platter">
          <div
            ref={recordRef}
            className="otv-record"
            data-keep-round
            role="slider"
            tabIndex={0}
            aria-label="Record. Turn it to scrub, tap to play or pause"
            aria-valuemin={0}
            aria-valuemax={Math.round(total)}
            aria-valuenow={Math.round(currentTime)}
            aria-valuetext={`${formatTime(currentTime)} of ${formatTime(total)}`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onKeyDown={onKeyDown}
          >
            <div className="otv-label" data-keep-round>
              {art && <img src={art} alt="" draggable={false} referrerPolicy="no-referrer" onError={handleArtworkError} />}
            </div>
          </div>
          <div ref={sheenRef} className="otv-sheen" data-keep-round />
          <div className="otv-hole" />
        </div>
        <div ref={armRef} className="otv-arm" style={{ transform: `rotate(${ARM_REST}deg)` }}>
          <Tonearm />
        </div>
        {scrubTime !== null && <div className="otv-scrub">{formatTime(scrubTime)}</div>}
      </div>

      <div className="otv-side">
        <div>
          <h2 className="otv-title">{track.title}</h2>
          <p className="otv-artist"><ArtistLink track={track} /></p>
        </div>
        <WavyBar
          isPlaying={isPlaying}
          reduceMotion={reduceMotion}
          getProgress={getProgress}
          getLevel={getLevel}
          onSeekFraction={(f) => total && onSeek(f * total)}
          redrawKey={track.id}
        />
        <div className="otv-times">
          <span>{formatTime(scrubTime ?? currentTime)}</span>
          <span>{formatTime(total)}</span>
        </div>
        <div className="otv-row">
          <ExpressiveButton icon="skip_previous" label="Previous" variant="tonal" size={56} onClick={onPrev} />
          <ExpressiveButton
            icon={isPlaying ? 'pause' : 'play_arrow'}
            label={isPlaying ? 'Pause' : 'Play'}
            variant="filled"
            size={72}
            width={isPlaying ? 104 : 72}
            selected={isPlaying}
            onClick={onTogglePlay}
          />
          <ExpressiveButton icon="skip_next" label="Next" variant="tonal" size={56} onClick={onNext} />
        </div>
        <div className="otv-row otv-tools">
          <ExpressiveButton icon="favorite" label={isLiked ? 'Unlike' : 'Like'} selected={isLiked} onClick={onToggleLike} />
          {onToggleShuffle && <ExpressiveButton icon="shuffle" label="Shuffle" selected={Boolean(isShuffled)} onClick={onToggleShuffle} />}
          {onToggleRepeat && (
            <ExpressiveButton
              icon={repeatMode === 'one' ? 'repeat_one' : 'repeat'}
              label={repeatMode === 'off' || !repeatMode ? 'Repeat off' : repeatMode === 'one' ? 'Repeat one' : 'Repeat all'}
              selected={Boolean(repeatMode && repeatMode !== 'off')}
              onClick={onToggleRepeat}
            />
          )}
          <ExpressiveButton icon="lyrics" label="Lyrics" onClick={onOpenLyrics} />
          <ExpressiveButton icon="queue_music" label="Queue" onClick={onOpenQueue} />
        </div>
      </div>
    </div>
  );
};
