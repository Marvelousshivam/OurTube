/**
 * M3 Expressive wavy progress, as a ring (around artwork) and as a bar.
 *
 * The played part is a sine wave whose height follows the music's loudness
 * (when the audio analyser has data; otherwise a steady wave) and which
 * flattens with a spring on pause. The rest of the track is a flat line.
 * Drawing happens in requestAnimationFrame straight into the SVG, so React
 * doesn't re-render every frame, and the loop stops once paused and settled.
 *
 * This file must not import the app's stores: the mini window uses the bar.
 */
import React, { useEffect, useRef, useState } from 'react';

interface WaveState {
  phase: number;
  amp: number;
}

interface WaveDriverOptions {
  isPlaying: boolean;
  reduceMotion?: boolean;
  /** Loudness 0..1, or null when unknown (a steady wave is drawn then). */
  getLevel?: () => number | null;
  /** Draws a frame; amp is 0..1 of the component's maximum wave height. */
  draw: (state: WaveState) => void;
  /** Redraw once when this changes while the loop is idle (a seek while paused). */
  redrawKey?: unknown;
}

/** Runs the wave: phase advances while playing, amplitude springs to its target. */
function useWaveDriver({ isPlaying, reduceMotion, getLevel, draw, redrawKey }: WaveDriverOptions) {
  const stateRef = useRef<WaveState & { vel: number }>({ phase: 0, amp: 0, vel: 0 });
  const drawRef = useRef(draw);
  drawRef.current = draw;
  const levelRef = useRef(getLevel);
  levelRef.current = getLevel;

  useEffect(() => {
    let raf = 0;
    let last = 0;
    const s = stateRef.current;
    const target = () => {
      if (!isPlaying) return 0;
      if (reduceMotion) return 0.35;
      const level = levelRef.current?.() ?? null;
      return level === null ? 0.6 : Math.min(1, 0.28 + level * 1.15);
    };
    const step = (now: number) => {
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
      last = now;
      // Spring the amplitude (stiffness 140, damping ratio 0.75): a soft
      // overshoot when the music swells, a quick settle on pause.
      const k = 140;
      const c = 2 * 0.75 * Math.sqrt(k);
      const a = -k * (s.amp - target()) - c * s.vel;
      s.vel += a * dt;
      s.amp += s.vel * dt;
      if (isPlaying && !reduceMotion) s.phase = (s.phase + dt * 4.2) % (Math.PI * 2000);
      drawRef.current(s);
      const settled = !isPlaying && Math.abs(s.amp) < 0.002 && Math.abs(s.vel) < 0.002;
      if (settled) {
        s.amp = 0;
        s.vel = 0;
        drawRef.current(s);
        raf = 0;
        return;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [isPlaying, reduceMotion]);

  // A change while idle (seek while paused, resize) still needs a frame.
  useEffect(() => {
    drawRef.current(stateRef.current);
  }, [redrawKey]);
}

// ---------------------------------------------------------------------------

export interface WavyRingProps {
  /** Outer size of the square SVG in px. */
  size: number;
  /** Radius of the ring's centre line. */
  radius: number;
  stroke?: number;
  isPlaying: boolean;
  reduceMotion?: boolean;
  getProgress: () => number;
  getLevel?: () => number | null;
  onSeekFraction?: (fraction: number) => void;
  /** Changes when the position jumps while paused. */
  redrawKey?: unknown;
  waves?: number;
}

const TAU = Math.PI * 2;
const START = -Math.PI / 2;

export const WavyRing: React.FC<WavyRingProps> = ({
  size,
  radius,
  stroke = 6,
  isPlaying,
  reduceMotion,
  getProgress,
  getLevel,
  onSeekFraction,
  redrawKey,
  waves = 18
}) => {
  const activeRef = useRef<SVGPathElement>(null);
  const trackRef = useRef<SVGPathElement>(null);
  const dragRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const c = size / 2;
  const maxAmp = Math.max(2, stroke * 0.75);

  useWaveDriver({
    isPlaying,
    reduceMotion,
    getLevel,
    redrawKey: `${redrawKey}|${size}|${radius}|${dragging}`,
    draw: ({ phase, amp }) => {
      const p = Math.min(1, Math.max(0, dragRef.current ?? getProgress()));
      const end = START + TAU * p;
      const A = amp * maxAmp;
      const steps = Math.max(2, Math.ceil((p * 360) / 2));
      let d = '';
      for (let i = 0; i <= steps; i++) {
        const t = START + (end - START) * (i / steps);
        // Fade the wave in over the first few degrees so the start is clean.
        const ease = Math.min(1, (t - START) / 0.35);
        const r = radius + A * ease * Math.sin(waves * t - phase);
        d += `${i ? 'L' : 'M'}${(c + r * Math.cos(t)).toFixed(2)} ${(c + r * Math.sin(t)).toFixed(2)}`;
      }
      activeRef.current?.setAttribute('d', p > 0.002 ? d : '');
      // The unplayed track, with a small gap after the head and before the start.
      const gap = (stroke * 1.6) / radius;
      const from = end + gap;
      const to = START + TAU - gap;
      if (to - from > 0.01) {
        const large = to - from > Math.PI ? 1 : 0;
        const x1 = c + radius * Math.cos(from);
        const y1 = c + radius * Math.sin(from);
        const x2 = c + radius * Math.cos(to);
        const y2 = c + radius * Math.sin(to);
        trackRef.current?.setAttribute(
          'd',
          `M${x1.toFixed(2)} ${y1.toFixed(2)}A${radius} ${radius} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`
        );
      } else {
        trackRef.current?.setAttribute('d', '');
      }
    }
  });

  const fractionAt = (svg: SVGSVGElement, clientX: number, clientY: number) => {
    const rect = svg.getBoundingClientRect();
    let a = Math.atan2(clientY - (rect.top + rect.height / 2), clientX - (rect.left + rect.width / 2)) - START;
    if (a < 0) a += TAU;
    return a / TAU;
  };

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role={onSeekFraction ? 'slider' : undefined}
      aria-label={onSeekFraction ? 'Seek' : undefined}
      aria-valuemin={onSeekFraction ? 0 : undefined}
      aria-valuemax={onSeekFraction ? 100 : undefined}
      style={{ position: 'absolute', inset: 0, overflow: 'visible', touchAction: 'none', pointerEvents: 'none' }}
    >
      <path ref={trackRef} fill="none" stroke="var(--md-sys-color-secondary-container)" strokeWidth={stroke} strokeLinecap="round" />
      <path
        ref={activeRef}
        fill="none"
        stroke="var(--md-sys-color-primary)"
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {onSeekFraction && (
        <circle
          cx={c}
          cy={c}
          r={radius}
          fill="none"
          stroke="transparent"
          strokeWidth={Math.max(30, stroke * 5)}
          style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
          onPointerDown={(e) => {
            const svg = e.currentTarget.ownerSVGElement;
            if (!svg) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            dragRef.current = fractionAt(svg, e.clientX, e.clientY);
            setDragging(true);
          }}
          onPointerMove={(e) => {
            const svg = e.currentTarget.ownerSVGElement;
            if (dragRef.current === null || !svg) return;
            const next = fractionAt(svg, e.clientX, e.clientY);
            // Don't wrap from the end back to the start mid-drag.
            if (Math.abs(next - dragRef.current) < 0.5) dragRef.current = next;
          }}
          onPointerUp={() => {
            if (dragRef.current !== null) onSeekFraction(dragRef.current);
            dragRef.current = null;
            setDragging(false);
          }}
          onPointerCancel={() => {
            dragRef.current = null;
            setDragging(false);
          }}
        />
      )}
    </svg>
  );
};

// ---------------------------------------------------------------------------

export interface WavyBarProps {
  isPlaying: boolean;
  reduceMotion?: boolean;
  getProgress: () => number;
  getLevel?: () => number | null;
  onSeekFraction?: (fraction: number) => void;
  height?: number;
  stroke?: number;
  redrawKey?: unknown;
  /** Waves per 100 px. */
  density?: number;
}

export const WavyBar: React.FC<WavyBarProps> = ({
  isPlaying,
  reduceMotion,
  getProgress,
  getLevel,
  onSeekFraction,
  height = 24,
  stroke = 4,
  redrawKey,
  density = 2.2
}) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<SVGPathElement>(null);
  const trackRef = useRef<SVGPathElement>(null);
  const thumbRef = useRef<SVGRectElement>(null);
  const [width, setWidth] = useState(0);
  const dragRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const mid = height / 2;
  const maxAmp = Math.max(1.5, (height - stroke * 2) / 2 - 2);

  useWaveDriver({
    isPlaying,
    reduceMotion,
    getLevel,
    redrawKey: `${redrawKey}|${width}|${dragging}`,
    draw: ({ phase, amp }) => {
      if (!width) return;
      const p = Math.min(1, Math.max(0, dragRef.current ?? getProgress()));
      const head = stroke / 2 + (width - stroke) * p;
      const k = (density * Math.PI * 2) / 100;
      const A = amp * maxAmp;
      let d = '';
      const steps = Math.max(1, Math.ceil(head / 3));
      for (let i = 0; i <= steps; i++) {
        const x = stroke / 2 + ((head - stroke / 2) * i) / steps;
        const ease = Math.min(1, (x - stroke / 2) / 14, (head - x) / 10 + 0.15);
        const y = mid + A * Math.max(0, ease) * Math.sin(k * x - phase);
        d += `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`;
      }
      activeRef.current?.setAttribute('d', p > 0.001 ? d : '');
      const gap = 6;
      const from = head + gap;
      const to = width - stroke / 2;
      trackRef.current?.setAttribute('d', to > from ? `M${from.toFixed(2)} ${mid}L${to.toFixed(2)} ${mid}` : '');
      if (thumbRef.current) {
        thumbRef.current.setAttribute('x', (head - 2).toFixed(2));
      }
    }
  });

  const fractionAt = (clientX: number) => {
    const rect = boxRef.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  return (
    <div
      ref={boxRef}
      role={onSeekFraction ? 'slider' : undefined}
      aria-label={onSeekFraction ? 'Seek' : undefined}
      aria-valuemin={onSeekFraction ? 0 : undefined}
      aria-valuemax={onSeekFraction ? 100 : undefined}
      tabIndex={onSeekFraction ? 0 : undefined}
      onKeyDown={(e) => {
        if (!onSeekFraction) return;
        if (e.key === 'ArrowRight') onSeekFraction(Math.min(1, getProgress() + 0.02));
        if (e.key === 'ArrowLeft') onSeekFraction(Math.max(0, getProgress() - 0.02));
      }}
      onPointerDown={(e) => {
        if (!onSeekFraction) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = fractionAt(e.clientX);
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (dragRef.current === null) return;
        dragRef.current = fractionAt(e.clientX);
      }}
      onPointerUp={() => {
        if (dragRef.current !== null) onSeekFraction?.(dragRef.current);
        dragRef.current = null;
        setDragging(false);
      }}
      onPointerCancel={() => {
        dragRef.current = null;
        setDragging(false);
      }}
      style={{
        position: 'relative',
        width: '100%',
        height,
        cursor: onSeekFraction ? 'pointer' : undefined,
        touchAction: 'none',
        outline: 'none'
      }}
    >
      <svg width="100%" height={height} style={{ display: 'block', overflow: 'visible' }}>
        <path ref={trackRef} fill="none" stroke="var(--md-sys-color-secondary-container)" strokeWidth={stroke} strokeLinecap="round" />
        <path
          ref={activeRef}
          fill="none"
          stroke="var(--md-sys-color-primary)"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <rect
          ref={thumbRef}
          y={dragging ? 0 : height * 0.12}
          width={4}
          height={dragging ? height : height * 0.76}
          rx={2}
          fill="var(--md-sys-color-primary)"
          style={{ transition: 'y 200ms var(--m3-spring-spatial-fast, ease), height 200ms var(--m3-spring-spatial-fast, ease)' }}
        />
      </svg>
    </div>
  );
};
