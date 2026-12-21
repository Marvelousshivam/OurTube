import { liveLevel } from '../../audio/audioBands';
import React, { useRef, useState, useCallback, useMemo, useEffect } from 'react';
import { getLivePlayheadSnapshot } from '../../hooks/useSmoothPlayhead';
import { useSettingsStore } from '../../store/settingsStore';

interface SonicWaveformScrubberProps {
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  onSeek: (time: number) => void;
  accentColor?: string;
  trackId?: string;
}

const formatTime = (secs: number) => {
  if (isNaN(secs) || secs < 0) return '0:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
};

export const SonicWaveformScrubber: React.FC<SonicWaveformScrubberProps> = ({
  currentTime,
  duration,
  isPlaying,
  onSeek,
  accentColor = 'currentColor',
  trackId = 'default'
}) => {
  const reduceMotion = useSettingsStore((s) => s.reduceMotion);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const barRefs = useRef<(HTMLDivElement | null)[]>([]);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const timeTextRef = useRef<HTMLSpanElement | null>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [dragFraction, setDragFraction] = useState<number | null>(null);
  const [hoverFraction, setHoverFraction] = useState<number | null>(null);

  const phaseRef = useRef(0);
  const energyRef = useRef(isPlaying && !reduceMotion ? 1 : 0);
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

  // Generate pseudo-deterministic, organic waveform bar heights for the track
  const barHeights = useMemo(() => {
    const barsCount = 42;
    const heights: number[] = [];
    const seed = trackId.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0) || 42;

    for (let i = 0; i < barsCount; i++) {
      const normalizedX = i / (barsCount - 1);
      const envelope = Math.sin(normalizedX * Math.PI);
      const noise = (((Math.sin(i * 1.7 + seed) * 10000) % 1) + 1) / 2;
      const h = Math.max(0.18, Math.min(1, envelope * 0.72 + noise * 0.36));
      heights.push(h);
    }
    return heights;
  }, [trackId]);

  const barHeightsRef = useRef(barHeights);
  barHeightsRef.current = barHeights;

  // Imperative 60fps loop synced directly to live audio clock — zero React re-renders per frame!
  useEffect(() => {
    let rafId = 0;
    let lastNow = performance.now();

    const applyFrame = (now: number) => {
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

      const activeHover = dragging.active && dragging.frac !== null ? dragging.frac : hoverRef.current;
      const targetEnergy = snap.moving && !dragging.active && !reduceMotion ? 1 : 0;

      // Smooth attack/release envelope so pausing settles organically instead of snapping
      energyRef.current += (targetEnergy - energyRef.current) * Math.min(1, dt * 10);
      if (Math.abs(energyRef.current - targetEnergy) < 0.004) {
        energyRef.current = targetEnergy;
      }

      if (snap.moving && !reduceMotion) {
        phaseRef.current = (phaseRef.current + dt * 7.5) % (Math.PI * 200);
      }

      if (playheadRef.current) {
        playheadRef.current.style.left = `${liveFrac * 100}%`;
      }
      if (timeTextRef.current && !dragging.active) {
        timeTextRef.current.textContent = formatTime(snap.time);
      }

      const heights = barHeightsRef.current;
      // With live audio, the bars near the playhead breathe with the music's
      // loudness instead of a fixed pulse.
      const loud = liveLevel();
      const energy = energyRef.current * (loud === null ? 1 : 0.35 + 1.3 * loud);
      const phase = phaseRef.current;

      for (let i = 0; i < heights.length; i++) {
        const bar = barRefs.current[i];
        if (!bar) continue;

        const barFraction = i / (heights.length - 1);
        const isPlayed = barFraction <= liveFrac;
        const dist = activeHover !== null ? Math.abs(barFraction - activeHover) : 1;
        const proximityBoost = activeHover !== null && dist < 0.13 ? (1 - dist / 0.13) * 0.46 : 0;

        const playheadDist = Math.abs(barFraction - liveFrac);
        const harmonicBoost =
          energy > 0.005 && playheadDist < 0.09
            ? Math.sin(phase + i * 0.85) * 0.22 * (1 - playheadDist / 0.09) * energy
            : 0;

        const px = Math.max(6, Math.min(48, heights[i] * 38 * (1 + proximityBoost + harmonicBoost)));
        const scaleY = px / 48;
        const scaleX = proximityBoost > 0 ? 1.2 : 1;
        bar.style.transform = `scale3d(${scaleX}, ${scaleY.toFixed(4)}, 1)`;
        bar.style.opacity = isPlayed ? '1' : proximityBoost > 0 ? '0.68' : '0.26';
      }

      const shouldContinue =
        snap.moving ||
        energyRef.current > 0.005 ||
        dragging.active;

      if (shouldContinue) {
        rafId = requestAnimationFrame(applyFrame);
      } else {
        rafId = 0;
      }
    };

    rafId = requestAnimationFrame(applyFrame);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [isPlaying, reduceMotion, isDragging, hoverFraction, trackId, currentTime, duration]);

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

  const displayTime = isDragging && dragFraction !== null ? dragFraction * duration : currentTime;
  const previewTime = activeFraction !== null && duration > 0 ? activeFraction * duration : null;

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '12px',
        width: '100%',
        userSelect: 'none',
        position: 'relative'
      }}
    >
      {/* Current Elapsed Time */}
      <span
        ref={timeTextRef}
        style={{
          fontSize: '12px',
          fontWeight: 700,
          fontVariantNumeric: 'tabular-nums',
          color: accentColor,
          opacity: 0.9,
          minWidth: '34px'
        }}
      >
        {formatTime(displayTime)}
      </span>

      {/* Waveform Bar Track Container */}
      <div
        ref={containerRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          if (!isDragging) setHoverFraction(null);
        }}
        style={{
          flex: 1,
          height: '52px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          cursor: 'pointer',
          position: 'relative',
          padding: '4px 0',
          touchAction: 'none'
        }}
      >
        {/* Floating M3 Hover / Scrub Timestamp Pill */}
        {activeFraction !== null && previewTime !== null && (
          <div
            style={{
              position: 'absolute',
              left: `${Math.max(6, Math.min(94, activeFraction * 100))}%`,
              top: '-28px',
              transform: 'translateX(-50%)',
              padding: '3px 9px',
              borderRadius: '9999px',
              backgroundColor: 'var(--md-sys-color-primary)',
              color: 'var(--md-sys-color-on-primary)',
              fontSize: '11px',
              fontWeight: 800,
              fontVariantNumeric: 'tabular-nums',
              letterSpacing: '0.03em',
              boxShadow: '0 4px 12px rgba(0, 0, 0, 0.35)',
              pointerEvents: 'none',
              zIndex: 20,
              whiteSpace: 'nowrap',
              animation: 'm3FadeScaleIn 120ms cubic-bezier(0.2, 0.9, 0.3, 1)'
            }}
          >
            {formatTime(previewTime)}
          </div>
        )}

        {/* GPU-composited Vertical Waveform Bars */}
        {barHeights.map((h, i) => {
          const barFraction = i / (barHeights.length - 1);
          const isPlayed = barFraction <= progress;
          const baseScaleY = Math.max(6, Math.min(48, h * 38)) / 48;

          return (
            <div
              key={i}
              ref={(el) => {
                barRefs.current[i] = el;
              }}
              style={{
                width: '3.5px',
                height: '48px',
                borderRadius: '9999px',
                backgroundColor: accentColor,
                opacity: isPlayed ? 1 : 0.26,
                transformOrigin: 'center',
                transform: `scale3d(1, ${baseScaleY.toFixed(4)}, 1)`,
                willChange: 'transform, opacity'
              }}
            />
          );
        })}

        {/* Hover Ghost Guide Line */}
        {hoverFraction !== null && !isDragging && (
          <div
            style={{
              position: 'absolute',
              left: `${hoverFraction * 100}%`,
              top: '6px',
              bottom: '6px',
              width: '1.5px',
              backgroundColor: accentColor,
              opacity: 0.38,
              borderRadius: '9999px',
              transform: 'translateX(-50%)',
              pointerEvents: 'none'
            }}
          />
        )}

        {/* Playhead Vertical Cursor Pill */}
        <div
          ref={playheadRef}
          style={{
            position: 'absolute',
            left: `${progress * 100}%`,
            top: isDragging ? '0px' : '2px',
            bottom: isDragging ? '0px' : '2px',
            width: isDragging ? '4px' : '2.5px',
            backgroundColor: accentColor,
            borderRadius: '9999px',
            boxShadow: isDragging
              ? '0 0 16px currentColor, 0 0 6px #ffffff'
              : '0 0 10px currentColor',
            transform: 'translateX(-50%)',
            pointerEvents: 'none',
            transition: 'width 150ms ease, top 150ms ease, bottom 150ms ease, box-shadow 150ms ease'
          }}
        />
      </div>

      {/* Total Duration */}
      <span
        style={{
          fontSize: '12px',
          fontWeight: 700,
          fontVariantNumeric: 'tabular-nums',
          color: accentColor,
          opacity: 0.78,
          minWidth: '34px',
          textAlign: 'right'
        }}
      >
        {formatTime(duration)}
      </span>
    </div>
  );
};
