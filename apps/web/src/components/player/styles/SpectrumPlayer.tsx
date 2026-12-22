/**
 * Spectrum: the music drawn from its real frequency bands (the same 32 bands
 * the other visualizers use, from the HTML analyser or the DAC engine's FFT).
 * Two views: Radial (bars around the round cover) and Bars (a full-width
 * analyser). Each bar keeps its peak for a moment before the cap falls.
 */
import React, { useEffect, useRef, useState } from 'react';
import type { PlayerStyleProps } from '../base/types';
import { formatTime } from '../base/types';
import { ExpressiveButton } from '../base/ExpressiveButton';
import { WavyBar } from '../base/WavyProgress';
import { ArtistLink } from '../base/ArtistLink';
import { ensureStyles } from '../base/ensureStyles';
import { useLivePlayback } from '../base/useLivePlayback';
import { readBands } from '../../../audio/audioBands';
import { sizedArtwork, handleArtworkError } from '../../../api/artworkService';

type View = 'radial' | 'bars';
const VIEW_KEY = 'ourtube_spectrum_view';

/** Seconds a peak cap holds before falling; fall speed in band units/s. */
const PEAK_HOLD = 0.35;
const PEAK_FALL = 1.1;

const CSS = `
.otsp { width: 100%; height: 100%; min-height: 0; display: grid; grid-template-rows: minmax(0, 1fr) auto; gap: clamp(12px, 2.5vh, 24px); padding: clamp(8px, 2vh, 24px) 20px; box-sizing: border-box; color: var(--md-sys-color-on-surface); max-width: 1180px; margin: 0 auto; }
.otsp-stage { position: relative; min-height: 220px; }
.otsp-stage canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.otsp-art { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); border-radius: 50%; overflow: hidden; box-shadow: 0 16px 40px var(--md-sys-elevation-shadow, rgba(0,0,0,0.35)); background: var(--md-sys-color-surface-container-high); }
.otsp-art img { width: 100%; height: 100%; object-fit: cover; display: block; }
.otsp[data-view='bars'] .otsp-art { display: none; }
.otsp-meta { display: flex; align-items: center; gap: 14px; }
.otsp-meta > div { min-width: 0; }
.otsp-thumb { width: 56px; height: 56px; flex: none; border-radius: 14px; object-fit: cover; display: none; }
.otsp[data-view='bars'] .otsp-thumb { display: block; }
.otsp-hint { position: absolute; left: 50%; bottom: 8px; transform: translateX(-50%); font-size: 12.5px; color: var(--md-sys-color-on-surface-variant); white-space: nowrap; }
.otsp-bottom { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px 20px; align-items: center; }
.otsp-meta { min-width: 0; }
.otsp-title { margin: 0; font-family: var(--font-display); font-stretch: var(--font-display-stretch, 100%); font-weight: var(--font-display-weight, 800); font-size: clamp(1.3rem, 2.6vw, 2rem); line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.otsp-artist { margin: 2px 0 0; font-size: 15px; font-weight: 600; color: var(--md-sys-color-on-surface-variant); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.otsp-views { display: inline-flex; padding: 4px; gap: 2px; border-radius: 999px; background: var(--md-sys-color-surface-container-high); }
.otsp-views button { border: 0; padding: 8px 14px; border-radius: 999px; background: transparent; color: var(--md-sys-color-on-surface-variant); font: 700 13px/1 var(--font-body, inherit); cursor: pointer; display: inline-flex; align-items: center; gap: 6px; transition: background-color 200ms ease, color 200ms ease; }
.otsp-views button[aria-pressed='true'] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); }
.otsp-views .material-symbols-rounded { font-size: 18px; }
.otsp-progress { grid-column: 1 / -1; }
.otsp-times { grid-column: 1 / -1; display: flex; justify-content: space-between; font-size: 12.5px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--md-sys-color-on-surface-variant); margin-top: -6px; }
.otsp-controls { grid-column: 1 / -1; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.otsp-controls > div { display: flex; align-items: center; gap: 8px; }
@media (max-width: 560px) {
  .otsp-controls { justify-content: space-between; }
  .otsp-controls > .otsp-transport { order: -1; flex-basis: 100%; justify-content: center; }
}
`;

function readView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'bars' ? 'bars' : 'radial';
  } catch {
    return 'radial';
  }
}

interface Colors {
  primary: string;
  tertiary: string;
  peak: string;
  faint: string;
}

function themeColors(el: Element): Colors {
  const cs = getComputedStyle(el);
  const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  return {
    primary: v('--md-sys-color-primary', '#a8c7fa'),
    tertiary: v('--md-sys-color-tertiary', '#d7bde4'),
    peak: v('--md-sys-color-on-surface', '#e3e3e3'),
    faint: v('--md-sys-color-outline-variant', '#444')
  };
}

export const SpectrumPlayer: React.FC<PlayerStyleProps> = ({
  track,
  isPlaying,
  currentTime,
  duration,
  isLiked,
  isWideScreen,
  repeatMode = 'off',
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
  ensureStyles('otsp-spectrum', CSS);
  const { getProgress, getLevel, reduceMotion } = useLivePlayback();
  const [view, setView] = useState<View>(readView);
  const [artSize, setArtSize] = useState(160);
  const [noData, setNoData] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playingRef = useRef(isPlaying);
  playingRef.current = isPlaying;
  const total = duration || track.duration || 0;

  const chooseView = (v: View) => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* private mode */
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    const root = rootRef.current;
    if (!canvas || !stage || !root) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const count = view === 'radial' ? 72 : 48;
    const raw = new Float32Array(count);
    const level = new Float32Array(count);
    const peak = new Float32Array(count);
    const held = new Float32Array(count);
    let colors = themeColors(root);
    let colorsAt = 0;
    let w = 0;
    let h = 0;
    let dpr = 1;
    let lastLive = performance.now();
    let shownNoData = false;

    const resize = () => {
      const r = stage.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = r.width;
      h = r.height;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      setArtSize(Math.round(Math.min(w, h) * 0.4));
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(stage);

    let raf = 0;
    let last = performance.now();
    const minFrame = reduceMotion ? 1000 / 20 : 0;

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (now - last < minFrame) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (now - colorsAt > 1000) {
        colors = themeColors(root);
        colorsAt = now;
      }

      const live = readBands(raw);
      if (!live) raw.fill(0);
      else lastLive = now;
      const missing = playingRef.current && now - lastLive > 3000;
      if (missing !== shownNoData) {
        shownNoData = missing;
        setNoData(missing);
      }

      for (let i = 0; i < count; i++) {
        const v = Math.min(1, Math.max(0, raw[i]));
        // Rise fast, fall smoothly.
        const k = v > level[i] ? 1 - Math.exp(-28 * dt) : 1 - Math.exp(-7 * dt);
        level[i] += (v - level[i]) * k;
        if (level[i] >= peak[i]) {
          peak[i] = level[i];
          held[i] = PEAK_HOLD;
        } else if (held[i] > 0) {
          held[i] -= dt;
        } else {
          peak[i] = Math.max(level[i], peak[i] - PEAK_FALL * dt);
        }
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (view === 'radial') drawRadial(ctx, w, h, count, level, peak, colors);
      else drawBars(ctx, w, h, count, level, peak, colors);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [view, reduceMotion]);

  const art = sizedArtwork(track.highResThumbnailUrl || track.thumbnailUrl, 544);

  return (
    <div ref={rootRef} className="otsp" data-view={view}>
      <div ref={stageRef} className="otsp-stage">
        <canvas ref={canvasRef} aria-hidden="true" />
        <div className="otsp-art" data-keep-round={view === 'radial' ? true : undefined} style={{ width: artSize, height: artSize }}>
          {art && <img src={art} alt="" referrerPolicy="no-referrer" onError={handleArtworkError} />}
        </div>
        {noData && <div className="otsp-hint">No sound data from this source yet</div>}
      </div>

      <div className="otsp-bottom">
        <div className="otsp-meta">
          {art && <img className="otsp-thumb" src={art} alt="" referrerPolicy="no-referrer" onError={handleArtworkError} />}
          <div>
            <h2 className="otsp-title">{track.title}</h2>
            <p className="otsp-artist"><ArtistLink track={track} /></p>
          </div>
        </div>
        <div className="otsp-views" role="group" aria-label="Visualizer view">
          <button type="button" aria-pressed={view === 'radial'} onClick={() => chooseView('radial')}>
            <span className="material-symbols-rounded" aria-hidden="true">radio_button_checked</span>
            {isWideScreen && 'Radial'}
          </button>
          <button type="button" aria-pressed={view === 'bars'} onClick={() => chooseView('bars')}>
            <span className="material-symbols-rounded" aria-hidden="true">equalizer</span>
            {isWideScreen && 'Bars'}
          </button>
        </div>
        <div className="otsp-progress">
          <WavyBar
            isPlaying={isPlaying}
            reduceMotion={reduceMotion}
            getProgress={getProgress}
            getLevel={getLevel}
            onSeekFraction={(f) => total && onSeek(f * total)}
            redrawKey={`${track.id}-${view}`}
          />
        </div>
        <div className="otsp-times">
          <span>{formatTime(currentTime)}</span>
          <span>{formatTime(total)}</span>
        </div>
        <div className="otsp-controls">
          <div>
            <ExpressiveButton icon="favorite" label={isLiked ? 'Unlike' : 'Like'} selected={isLiked} onClick={onToggleLike} />
            {onToggleShuffle && <ExpressiveButton icon="shuffle" label="Shuffle" selected={Boolean(isShuffled)} onClick={onToggleShuffle} />}
          </div>
          <div className="otsp-transport">
            <ExpressiveButton icon="skip_previous" label="Previous" variant="tonal" size={52} onClick={onPrev} />
            <ExpressiveButton
              icon={isPlaying ? 'pause' : 'play_arrow'}
              label={isPlaying ? 'Pause' : 'Play'}
              variant="filled"
              size={64}
              width={isPlaying ? 96 : 64}
              selected={isPlaying}
              onClick={onTogglePlay}
            />
            <ExpressiveButton icon="skip_next" label="Next" variant="tonal" size={52} onClick={onNext} />
          </div>
          <div>
            {onToggleRepeat && (
              <ExpressiveButton
                icon={repeatMode === 'one' ? 'repeat_one' : 'repeat'}
                label={repeatMode === 'off' ? 'Repeat off' : repeatMode === 'one' ? 'Repeat one' : 'Repeat all'}
                selected={repeatMode !== 'off'}
                onClick={onToggleRepeat}
              />
            )}
            <ExpressiveButton icon="lyrics" label="Lyrics" onClick={onOpenLyrics} />
            <ExpressiveButton icon="queue_music" label="Queue" onClick={onOpenQueue} />
          </div>
        </div>
      </div>
    </div>
  );
};

function drawRadial(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  count: number,
  level: Float32Array,
  peak: Float32Array,
  c: Colors
) {
  const cx = w / 2;
  const cy = h / 2;
  // Bar, gap and peak dot all fit inside the shorter side.
  const inner = Math.min(w, h) * 0.22;
  const reach = Math.min(w, h) * 0.22;
  const half = count / 2;
  // Mirror: low bands at the top, high bands meeting at the bottom on both sides.
  ctx.lineCap = 'round';
  const barWidth = Math.max(2, ((Math.PI * 2 * inner) / count) * 0.55);
  ctx.lineWidth = barWidth;
  const grad = ctx.createRadialGradient(cx, cy, inner, cx, cy, inner + reach);
  grad.addColorStop(0, c.primary);
  grad.addColorStop(1, c.tertiary);

  // Faint base ring.
  ctx.strokeStyle = c.faint;
  ctx.globalAlpha = 0.6;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, inner - 6, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.lineWidth = barWidth;

  for (let i = 0; i < count; i++) {
    const band = i < half ? i : count - 1 - i;
    const idx = Math.round((band / Math.max(1, half - 1)) * (count - 1));
    const v = level[idx];
    const p = peak[idx];
    const a = -Math.PI / 2 + (i / count) * Math.PI * 2;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const len = 3 + v * reach;
    ctx.strokeStyle = grad;
    ctx.beginPath();
    ctx.moveTo(cx + cos * inner, cy + sin * inner);
    ctx.lineTo(cx + cos * (inner + len), cy + sin * (inner + len));
    ctx.stroke();
    if (p > 0.02) {
      const r = inner + 3 + p * reach + barWidth * 1.2;
      ctx.fillStyle = c.peak;
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.arc(cx + cos * r, cy + sin * r, barWidth * 0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }
}

function drawBars(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  count: number,
  level: Float32Array,
  peak: Float32Array,
  c: Colors
) {
  const gap = Math.max(2, (w / count) * 0.22);
  const bw = (w - gap * (count - 1)) / count;
  const floor = h - 4;
  const maxH = h - 22;
  const grad = ctx.createLinearGradient(0, floor, 0, floor - maxH);
  grad.addColorStop(0, c.primary);
  grad.addColorStop(1, c.tertiary);
  const radius = Math.min(bw / 2, 8);

  for (let i = 0; i < count; i++) {
    const x = i * (bw + gap);
    const bh = Math.max(4, level[i] * maxH);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(x, floor - bh, bw, bh, [radius, radius, 2, 2]);
    ctx.fill();
    const p = peak[i];
    if (p > 0.02) {
      ctx.fillStyle = c.peak;
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.roundRect(x, floor - p * maxH - 10, bw, 4, 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }
}
