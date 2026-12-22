/**
 * The Compact player: artwork, a title that scrolls when it doesn't fit, a
 * wavy progress bar and three buttons. Used by the Compact player style and
 * by the desktop mini window, so it takes everything as props and must not
 * import the app's stores.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ensureStyles } from './ensureStyles';
import { WavyBar } from './WavyProgress';

// M3 Expressive spatial-fast spring as a fallback for windows that don't load
// tokens.css (the mini player).
const SPRING_FAST =
  'linear(0, 0.0273 2.5%, 0.0982 5%, 0.198 7.5%, 0.314 10%, 0.436 12.5%, 0.5563 15%, 0.6689 17.5%, 0.77 20%, 0.8572 22.5%, 0.9296 25%, 0.9872 27.5%, 1.0307 30%, 1.0615 32.5%, 1.0813 35%, 1.0918 37.5%, 1.0948 40%, 1.0921 42.5%, 1.0853 45%, 1.0758 47.5%, 1.0648 50%, 1.0532 52.5%, 1.0419 55%, 1.0312 57.5%, 1.0216 60%, 1.0134 62.5%, 1.0066 65%, 1.0011 67.5%, 0.997 70%, 0.9941 72.5%, 0.9923 75%, 0.9913 77.5%, 0.991 80%, 0.9913 82.5%, 0.9919 85%, 0.9928 87.5%, 0.9939 90%, 0.995 92.5%, 0.9961 95%, 0.9971 97.5%, 1)';
const SPRING = `var(--m3-spring-spatial-fast, ${SPRING_FAST})`;

const CSS = `
.otc { --otc-scale: 1; display: flex; gap: calc(12px * var(--otc-scale)); align-items: stretch; width: 100%; height: 100%; color: var(--md-sys-color-on-surface); }
.otc-art {
  flex: 0 0 auto; aspect-ratio: 1; height: 100%;
  border-radius: calc(22px * var(--otc-scale)); overflow: hidden;
  background: var(--md-sys-color-primary-container); color: var(--md-sys-color-on-primary-container);
  display: flex; align-items: center; justify-content: center;
  transition: transform 412ms ${SPRING}, border-radius 412ms ${SPRING};
}
.otc[data-playing='false'] .otc-art { transform: scale(0.94); border-radius: calc(30px * var(--otc-scale)); }
.otc-art img { width: 100%; height: 100%; object-fit: cover; pointer-events: none; }
.otc-body { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; justify-content: space-between; gap: calc(2px * var(--otc-scale)); }
.otc-top { display: flex; align-items: flex-start; gap: 4px; }
.otc-text { flex: 1 1 auto; min-width: 0; }
.otc-marquee { overflow: hidden; white-space: nowrap; mask-image: linear-gradient(90deg, #000 88%, transparent); }
.otc-marquee[data-fits='true'] { mask-image: none; }
.otc-marquee > span { display: inline-block; padding-right: 32px; }
.otc-marquee[data-fits='false'] > span { animation: otcMarquee var(--otc-marquee-time, 12s) linear infinite; animation-delay: 2s; }
@keyframes otcMarquee { 0%, 8% { transform: translateX(0); } 100% { transform: translateX(-50%); } }
.otc-title { font-family: var(--font-display, 'Roboto Flex', system-ui, sans-serif); font-stretch: var(--font-display-stretch, 100%); font-size: calc(14px * var(--otc-scale)); font-weight: 800; line-height: 1.3; }
.otc-artist { font-size: calc(12px * var(--otc-scale)); line-height: 1.35; color: var(--md-sys-color-on-surface-variant); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.otc-actions { display: flex; gap: 2px; margin: -4px -4px 0 0; }
.otc-row { display: flex; align-items: center; gap: calc(4px * var(--otc-scale)); }
.otc-icon {
  width: calc(32px * var(--otc-scale)); height: calc(32px * var(--otc-scale)); border: 0; padding: 0;
  border-radius: calc(16px * var(--otc-scale));
  display: inline-flex; align-items: center; justify-content: center;
  background: transparent; color: var(--md-sys-color-on-surface); cursor: pointer;
  transition: background-color 150ms ease, border-radius 260ms ${SPRING}, transform 260ms ${SPRING};
}
.otc-icon:hover { background: color-mix(in srgb, var(--md-sys-color-on-surface) 10%, transparent); }
.otc-icon:active { transform: scale(0.9); border-radius: calc(10px * var(--otc-scale)); }
.otc-icon:focus-visible, .otc-play:focus-visible { outline: 2px solid var(--md-sys-color-primary); outline-offset: 2px; }
.otc-play {
  width: calc(44px * var(--otc-scale)); height: calc(40px * var(--otc-scale)); border: 0; padding: 0; cursor: pointer;
  border-radius: calc(20px * var(--otc-scale));
  background: var(--md-sys-color-primary); color: var(--md-sys-color-on-primary);
  display: inline-flex; align-items: center; justify-content: center;
  transition: border-radius 320ms ${SPRING}, width 320ms ${SPRING}, transform 220ms ${SPRING}, background-color 300ms ease;
}
.otc-play[data-playing='true'] { border-radius: calc(12px * var(--otc-scale)); width: calc(56px * var(--otc-scale)); }
.otc-play:active { transform: scale(0.92); border-radius: calc(8px * var(--otc-scale)); }
.otc-play:disabled { opacity: 0.5; cursor: default; }
.otc-time { margin-left: auto; font-size: calc(11px * var(--otc-scale)); font-weight: 600; font-variant-numeric: tabular-nums; color: var(--md-sys-color-on-surface-variant); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
@media (prefers-reduced-motion: reduce) {
  .otc *, .otc { transition-duration: 0.01ms !important; animation: none !important; }
}
`;

export interface CompactPlayerCardProps {
  hasTrack: boolean;
  title: string;
  artist: string;
  artworkUrl: string | null;
  isPlaying: boolean;
  isBuffering?: boolean;
  isLiked: boolean;
  getProgress: () => number;
  getLevel?: () => number | null;
  /** Elapsed time text, plus anything to show beside it (quality badge). */
  timeText: string;
  /** Changes when the position jumps (redraws the bar while paused). */
  positionKey?: unknown;
  /** 1 = the mini window's 380 × 132 size. */
  scale?: number;
  reduceMotion?: boolean;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onToggleLike: () => void;
  onSeekFraction?: (fraction: number) => void;
  /** Buttons in the top-right corner (the mini window's open and close). */
  actions?: React.ReactNode;
  /** Marks the parts that drag the window (the mini window). */
  dragRegion?: boolean;
}

export const CompactIconButton: React.FC<{
  icon: string;
  label: string;
  onClick: () => void;
  filled?: boolean;
  size?: number;
}> = ({ icon, label, onClick, filled, size = 22 }) => (
  <button type="button" className="otc-icon" aria-label={label} title={label} onClick={onClick}>
    <span
      className="material-symbols-rounded" aria-hidden="true"
      style={{ fontSize: `calc(${size}px * var(--otc-scale))`, fontVariationSettings: `'FILL' ${filled ? 1 : 0}, 'wght' 500` }}
    >
      {icon}
    </span>
  </button>
);

const Marquee: React.FC<{ text: string; className: string; drag?: boolean }> = ({ text, className, drag }) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(true);
  useEffect(() => {
    const box = boxRef.current;
    const inner = textRef.current;
    if (!box || !inner) return;
    const measure = () => setFits(inner.offsetWidth - 32 <= box.clientWidth + 1);
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    measure();
    return () => ro.disconnect();
  }, [text]);
  const drag_ = drag ? { 'data-tauri-drag-region': true } : {};
  return (
    <div
      ref={boxRef}
      className={`otc-marquee ${className}`}
      data-fits={fits}
      title={text}
      style={{ ['--otc-marquee-time' as string]: `${Math.max(8, text.length * 0.35)}s` }}
      {...drag_}
    >
      <span ref={textRef} {...drag_}>
        {text}
      </span>
      {!fits && (
        <span aria-hidden {...drag_}>
          {text}
        </span>
      )}
    </div>
  );
};

export const CompactPlayerCard: React.FC<CompactPlayerCardProps> = ({
  hasTrack,
  title,
  artist,
  artworkUrl,
  isPlaying,
  isBuffering,
  isLiked,
  getProgress,
  getLevel,
  timeText,
  positionKey,
  scale = 1,
  reduceMotion,
  onTogglePlay,
  onPrev,
  onNext,
  onToggleLike,
  onSeekFraction,
  actions,
  dragRegion
}) => {
  ensureStyles('otc-card', CSS);
  const drag = dragRegion ? { 'data-tauri-drag-region': true } : {};
  return (
    <div className="otc" data-playing={isPlaying} style={{ ['--otc-scale' as string]: scale }} {...drag}>
      <div className="otc-art" {...drag}>
        {artworkUrl ? (
          <img src={artworkUrl} alt="" draggable={false} referrerPolicy="no-referrer" />
        ) : (
          <span className="material-symbols-rounded" aria-hidden="true" style={{ fontSize: 36 * scale }}>
            music_note
          </span>
        )}
      </div>

      <div className="otc-body" {...drag}>
        <div className="otc-top" {...drag}>
          <div className="otc-text" {...drag}>
            <Marquee className="otc-title" text={hasTrack ? title : 'Nothing playing'} drag={dragRegion} />
            <div className="otc-artist" {...drag}>
              {hasTrack ? artist : 'Pick something in OurTube'}
            </div>
          </div>
          {actions && <div className="otc-actions">{actions}</div>}
        </div>

        <div className="otc-row">
          <CompactIconButton
            icon="favorite"
            label={isLiked ? 'Remove like' : 'Like'}
            filled={isLiked}
            size={20}
            onClick={onToggleLike}
          />
          <CompactIconButton icon="skip_previous" label="Previous" filled onClick={onPrev} />
          <button
            type="button"
            className="otc-play"
            data-playing={isPlaying}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            title={isPlaying ? 'Pause' : 'Play'}
            onClick={onTogglePlay}
            disabled={!hasTrack}
          >
            <span
              className="material-symbols-rounded" aria-hidden="true"
              style={{ fontSize: 26 * scale, fontVariationSettings: "'FILL' 1, 'wght' 600" }}
            >
              {isBuffering ? 'progress_activity' : isPlaying ? 'pause' : 'play_arrow'}
            </span>
          </button>
          <CompactIconButton icon="skip_next" label="Next" filled onClick={onNext} />
          <span className="otc-time">{timeText}</span>
        </div>

        <WavyBar
          isPlaying={isPlaying && !isBuffering}
          reduceMotion={reduceMotion}
          getProgress={getProgress}
          getLevel={getLevel}
          onSeekFraction={hasTrack ? onSeekFraction : undefined}
          height={Math.round(18 * scale)}
          stroke={Math.max(3, Math.round(3.5 * scale))}
          redrawKey={positionKey}
        />
      </div>
    </div>
  );
};
