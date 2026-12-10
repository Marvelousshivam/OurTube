import React, { useState, useRef, useEffect, useCallback } from 'react';
import { getLivePlayheadSnapshot } from '../../hooks/useSmoothPlayhead';
import { useSettingsStore } from '../../store/settingsStore';

interface ExpressiveScrubberProps {
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  onSeek: (time: number) => void;
  accentColor?: string;
  className?: string;
}

const formatTime = (secs: number) => {
  if (isNaN(secs) || secs < 0) return '0:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
};

export const ExpressiveScrubber: React.FC<ExpressiveScrubberProps> = ({
  currentTime,
  duration,
  isPlaying,
  onSeek,
  accentColor = 'var(--md-sys-color-primary)',
  className
}) => {
  const reduceMotion = useSettingsStore((s) => s.reduceMotion);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wavePathRef = useRef<SVGPathElement | null>(null);
  const unplayedLineRef = useRef<SVGLineElement | null>(null);
  const thumbRectRef = useRef<SVGRectElement | null>(null);
  const timeTextRef = useRef<HTMLSpanElement | null>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [dragFraction, setDragFraction] = useState<number | null>(null);
  const [hoverFraction, setHoverFraction] = useState<number | null>(null);

  const waveOffsetRef = useRef(0);
  const amplitudeRef = useRef(isPlaying && !reduceMotion ? 3.8 : 0);
  const dragRef = useRef<{ active: boolean; frac: number | null }>({ active: false, frac: null });
  const hoverRef = useRef<number | null>(null);
  const durationRef = useRef(duration);

  dragRef.current = { active: isDragging, frac: dragFraction };
  hoverRef.current = hoverFraction;
  durationRef.current = duration;

  const progress =
    duration > 0
      ? isDragging && dragFraction !== null
        ? dragFraction
        : Math.min(1, currentTime / duration)
      : 0;
  const activeFraction = isDragging && dragFraction !== null ? dragFraction : hoverFraction;

  // Imperative SVG path + playhead loop: zero React re-renders per frame, continuous phase across pause/resume
  useEffect(() => {
    let animId = 0;
    let lastNow = performance.now();
    const width = 1000;
    const height = 28;
    const centerY = height / 2;
    const wavelength = 34;

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - lastNow) / 1000));
      lastNow = now;

      const snap = getLivePlayheadSnapshot(now);
      const dur = snap.duration || durationRef.current;
      const dragging = dragRef.current;
      const liveFrac =
        dragging.active && dragging.frac !== null
          ? dragging.frac
          : dur > 0
            ? snap.progress
            : 0;
      const playheadX = liveFrac * width;

      const targetAmp = snap.moving && !dragging.active && !reduceMotion ? 3.8 : 0;
      amplitudeRef.current += (targetAmp - amplitudeRef.current) * Math.min(1, dt * 11);
      if (Math.abs(amplitudeRef.current - targetAmp) < 0.02) {
        amplitudeRef.current = targetAmp;
      }

      if (snap.moving && !dragging.active && !reduceMotion) {
        waveOffsetRef.current = (waveOffsetRef.current + dt * 6.5) % (Math.PI * 200);
      }

      const amp = amplitudeRef.current;
      const offset = waveOffsetRef.current;

      let d = `M 0 ${centerY}`;
      if (amp > 0.05 && playheadX > 0) {
        const steps = Math.max(2, Math.floor(playheadX / 4));
        for (let i = 1; i <= steps; i++) {
          const x = (i / steps) * playheadX;
          const edgeTaper = Math.min(1, Math.min(x / 24, (playheadX - x) / 18));
          const y =
            centerY +
            Math.sin((x / wavelength) * Math.PI * 2 - offset) * amp * Math.max(0.25, edgeTaper);
          d += ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
        }
      } else {
        d += ` L ${playheadX.toFixed(1)} ${centerY}`;
      }

      if (wavePathRef.current) {
        wavePathRef.current.setAttribute('d', d);
      }
      if (unplayedLineRef.current) {
        unplayedLineRef.current.setAttribute('x1', String(Math.min(width, playheadX + 10)));
      }
      if (thumbRectRef.current) {
        const halfW = dragging.active ? 5 : hoverRef.current !== null ? 4 : 3.5;
        thumbRectRef.current.setAttribute('x', String(Math.max(0, playheadX - halfW)));
      }
      if (timeTextRef.current && !dragging.active) {
        timeTextRef.current.textContent = formatTime(snap.time);
      }

      if (snap.moving || amplitudeRef.current > 0.05 || dragging.active) {
        animId = requestAnimationFrame(tick);
      } else {
        animId = 0;
      }
    };

    animId = requestAnimationFrame(tick);
    return () => {
      if (animId) cancelAnimationFrame(animId);
    };
  }, [isPlaying, isDragging, hoverFraction, reduceMotion, currentTime, duration]);

  const calculateFraction = useCallback((clientX: number) => {
    if (!containerRef.current) return 0;
    const rect = containerRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    return rect.width > 0 ? x / rect.width : 0;
  }, []);

  const handlePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    setIsDragging(true);
    const frac = calculateFraction(e.clientX);
    setDragFraction(frac);
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const frac = calculateFraction(e.clientX);
    if (isDragging) {
      setDragFraction(frac);
    } else {
      setHoverFraction(frac);
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!isDragging) return;
    const frac = calculateFraction(e.clientX);
    setIsDragging(false);
    setDragFraction(null);
    onSeek(frac * duration);
    (e.target as HTMLElement).releasePointerCapture?.(e.pointerId);
  };

  const displayCurrentTime =
    isDragging && dragFraction !== null ? dragFraction * duration : currentTime;
  const previewTime = activeFraction !== null && duration > 0 ? activeFraction * duration : null;

  const width = 1000;
  const height = 28;
  const centerY = height / 2;
  const playheadX = progress * width;
  const initialWavePath = `M 0 ${centerY} L ${playheadX.toFixed(1)} ${centerY}`;

  return (
    <div className={className} style={{ width: '100%', userSelect: 'none', position: 'relative' }}>
      <div
        ref={containerRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          if (!isDragging) setHoverFraction(null);
        }}
        onPointerCancel={() => {
          setIsDragging(false);
          setDragFraction(null);
          setHoverFraction(null);
        }}
        style={{
          height: '36px',
          display: 'flex',
          alignItems: 'center',
          cursor: 'pointer',
          position: 'relative',
          touchAction: 'none'
        }}
      >
        {/* Floating Hover / Drag Timestamp Preview Pill */}
        {activeFraction !== null && previewTime !== null && (
          <div
            style={{
              position: 'absolute',
              left: `${Math.max(5, Math.min(95, activeFraction * 100))}%`,
              top: '-24px',
              transform: 'translateX(-50%)',
              padding: '3px 9px',
              borderRadius: '9999px',
              backgroundColor: 'var(--md-sys-color-primary)',
              color: 'var(--md-sys-color-on-primary)',
              fontSize: '11px',
              fontWeight: 800,
              fontVariantNumeric: 'tabular-nums',
              boxShadow: '0 4px 12px rgba(0,0,0,0.35)',
              pointerEvents: 'none',
              zIndex: 20,
              whiteSpace: 'nowrap'
            }}
          >
            {formatTime(previewTime)}
          </div>
        )}

        <svg
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          style={{ width: '100%', height: '28px', overflow: 'visible' }}
        >
          {/* Unplayed flat track */}
          <line
            ref={unplayedLineRef}
            x1={Math.min(width, playheadX + 10)}
            y1={centerY}
            x2={width}
            y2={centerY}
            stroke="var(--md-sys-color-surface-container-highest)"
            strokeWidth="4.5"
            strokeLinecap="round"
          />

          {/* Hover ghost preview segment */}
          {hoverFraction !== null && hoverFraction > progress && (
            <line
              x1={playheadX}
              y1={centerY}
              x2={hoverFraction * width}
              y2={centerY}
              stroke={accentColor}
              strokeOpacity="0.32"
              strokeWidth="4.5"
              strokeLinecap="round"
            />
          )}

          {/* Played wavy/settled line */}
          <path
            ref={wavePathRef}
            d={initialWavePath}
            fill="none"
            stroke={accentColor}
            strokeWidth="4.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* M3 Expressive Vertical Pill Thumb */}
          <rect
            ref={thumbRectRef}
            x={Math.max(0, playheadX - (isDragging ? 5 : hoverFraction !== null ? 4 : 3.5))}
            y={isDragging ? centerY - 12 : hoverFraction !== null ? centerY - 10 : centerY - 8}
            width={isDragging ? 10 : hoverFraction !== null ? 8 : 7}
            height={isDragging ? 24 : hoverFraction !== null ? 20 : 16}
            rx={isDragging ? 5 : 3.5}
            fill={accentColor}
            style={{
              transition: isDragging ? 'none' : 'y 150ms ease, height 150ms ease, width 150ms ease',
              filter:
                isDragging || hoverFraction !== null
                  ? 'drop-shadow(0 2px 10px rgba(0,0,0,0.45))'
                  : 'none'
            }}
          />
        </svg>
      </div>

      {/* Time indicators */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          marginTop: '2px',
          fontSize: '12px',
          fontWeight: 700,
          fontVariantNumeric: 'tabular-nums',
          color: 'var(--md-sys-color-on-surface-variant)',
          letterSpacing: '0.02em'
        }}
      >
        <span ref={timeTextRef} style={{ color: isDragging ? accentColor : 'inherit' }}>
          {formatTime(displayCurrentTime)}
        </span>
        <span>{formatTime(duration)}</span>
      </div>
    </div>
  );
};
