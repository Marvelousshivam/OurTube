import { liveLevel } from '../../audio/audioBands';
import React, { useMemo, useRef, useState, useCallback, useEffect } from 'react';
import { getLivePlayheadSnapshot } from '../../hooks/useSmoothPlayhead';
import { useSettingsStore } from '../../store/settingsStore';

interface TopographicalWaveformProps {
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  trackId: string;
  onSeek?: (time: number) => void;
  accentColor?: string;
}

const formatTime = (secs: number) => {
  if (isNaN(secs) || secs < 0) return '0:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
};

function buildSmoothPath(pts: { x: number; y: number }[]): string {
  let d = `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;

    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return d;
}

function computeTerrainPaths(baseNoise: number[], phase: number, energy: number, progressFrac: number) {
  const numPoints = baseNoise.length;
  const tops: { x: number; y: number }[] = [];
  const bottoms: { x: number; y: number }[] = [];
  const secondaryTops: { x: number; y: number }[] = [];

  for (let i = 0; i < numPoints; i++) {
    const norm = i / (numPoints - 1);
    const x = norm * 100;
    const angle = norm * Math.PI * 3.2;
    const noise = baseNoise[i];

    const edgeEnvelope = Math.sin(norm * Math.PI);
    const liveMotion =
      energy > 0.005
        ? (Math.sin(angle * 2.2 - phase * 1.3) * 4.2 +
            Math.cos(angle * 3.5 + phase * 0.9) * 2.8) *
          (0.35 + 0.65 * edgeEnvelope) *
          energy
        : 0;

    const distFromPlayhead = Math.abs(norm - progressFrac);
    const playheadBoost =
      energy > 0.005 && distFromPlayhead < 0.14
        ? Math.cos((distFromPlayhead / 0.14) * (Math.PI / 2)) *
          4.5 *
          Math.sin(phase * 2.2 + i) *
          energy
        : 0;

    const baseTop = 24 + Math.sin(angle * 1.2) * 9 + Math.cos(angle * 2.1) * 5;
    const topY = Math.max(5, Math.min(42, baseTop + noise + liveMotion - playheadBoost));

    const baseBottom = 45 + Math.sin(angle * 1.5) * 6 + Math.cos(angle * 2.8) * 3;
    const bottomY = Math.max(36, Math.min(56, baseBottom + noise * 0.5 - liveMotion * 0.45));

    const secY = Math.max(
      10,
      Math.min(
        48,
        32 +
          Math.cos(angle * 1.8 + phase * 0.8 * energy) * 7 +
          Math.sin(angle * 2.9 - phase * 1.1 * energy) * 4 -
          noise * 0.6
      )
    );

    tops.push({ x, y: topY });
    bottoms.push({ x, y: bottomY });
    secondaryTops.push({ x, y: secY });
  }

  const topPath = buildSmoothPath(tops);
  const secondaryPath = buildSmoothPath(secondaryTops);
  const bottomPathReversed = buildSmoothPath([...bottoms].reverse());
  const fullArea = `${topPath} L 100 ${bottoms[bottoms.length - 1].y.toFixed(2)} ${bottomPathReversed} Z`;

  return { topPath, secondaryPath, fullArea };
}

export const TopographicalWaveform: React.FC<TopographicalWaveformProps> = ({
  currentTime,
  duration,
  isPlaying,
  trackId,
  onSeek,
  accentColor = 'var(--md-sys-color-primary)'
}) => {
  const reduceMotion = useSettingsStore((s) => s.reduceMotion);
  const containerRef = useRef<HTMLDivElement>(null);
  const areaBgRef = useRef<SVGPathElement | null>(null);
  const secBgRef = useRef<SVGPathElement | null>(null);
  const topBgRef = useRef<SVGPathElement | null>(null);
  const areaFgRef = useRef<SVGPathElement | null>(null);
  const secFgRef = useRef<SVGPathElement | null>(null);
  const topFgRef = useRef<SVGPathElement | null>(null);
  const clipRectRef = useRef<SVGRectElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const haloRef = useRef<HTMLDivElement | null>(null);

  const [isHovering, setIsHovering] = useState(false);
  const [hoverFrac, setHoverFrac] = useState<number | null>(null);

  const phaseRef = useRef(0);
  const energyRef = useRef(isPlaying && !reduceMotion ? 1 : 0);
  const durationRef = useRef(duration);
  durationRef.current = duration;

  const progressFrac = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;

  // Deterministically generate base terrain seeds from trackId
  const baseNoise = useMemo(() => {
    let seed = 0;
    for (let i = 0; i < trackId.length; i++) {
      seed = (seed * 31 + trackId.charCodeAt(i)) & 0xffffff;
    }
    const pseudoRandom = () => {
      seed = (seed * 16807 + 7) & 0x7fffffff;
      return (seed % 1000) / 1000;
    };

    const numPoints = 32;
    return Array.from({ length: numPoints }, () => (pseudoRandom() - 0.5) * 9);
  }, [trackId]);

  const baseNoiseRef = useRef(baseNoise);
  baseNoiseRef.current = baseNoise;

  // Initial static path for SSR/first paint
  const initialPaths = useMemo(
    () => computeTerrainPaths(baseNoise, 0, isPlaying && !reduceMotion ? 1 : 0, progressFrac),
    [baseNoise]
  );

  // Smooth 60fps imperative SVG wave + playhead interpolation loop (zero React re-renders!)
  useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;

      const snap = getLivePlayheadSnapshot(now);
      const dur = snap.duration || durationRef.current;
      const liveFrac = dur > 0 ? snap.progress : 0;

      const targetEnergy = snap.moving && !reduceMotion ? 1 : 0;
      energyRef.current += (targetEnergy - energyRef.current) * Math.min(1, dt * 9);
      if (Math.abs(energyRef.current - targetEnergy) < 0.004) {
        energyRef.current = targetEnergy;
      }

      if (snap.moving && !reduceMotion) {
        phaseRef.current = (phaseRef.current + dt * 2.4) % (Math.PI * 200);
      }

      const { topPath, secondaryPath, fullArea } = computeTerrainPaths(
        baseNoiseRef.current,
        phaseRef.current,
        energyRef.current,
        liveFrac
      );

      areaBgRef.current?.setAttribute('d', fullArea);
      secBgRef.current?.setAttribute('d', secondaryPath);
      topBgRef.current?.setAttribute('d', topPath);
      areaFgRef.current?.setAttribute('d', fullArea);
      secFgRef.current?.setAttribute('d', secondaryPath);
      topFgRef.current?.setAttribute('d', topPath);
      clipRectRef.current?.setAttribute('width', `${liveFrac * 100}`);

      if (playheadRef.current) {
        playheadRef.current.style.left = `${liveFrac * 100}%`;
      }
      if (haloRef.current && energyRef.current > 0.005) {
        // Live loudness drives the halo when the player can hear the audio.
        const loud = liveLevel();
        const pulse = loud === null ? Math.sin(phaseRef.current * 1.6) : loud * 1.6 - 0.6;
        haloRef.current.style.opacity = String((0.45 + 0.35 * pulse) * energyRef.current);
        haloRef.current.style.transform = `scaleY(${1 + 0.08 * pulse * energyRef.current})`;
      }

      if (snap.moving || energyRef.current > 0.005) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [isPlaying, reduceMotion, trackId, currentTime, duration]);

  const handlePointer = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!containerRef.current || !onSeek || duration <= 0) return;
      const rect = containerRef.current.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      onSeek(frac * duration);
    },
    [onSeek, duration]
  );

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setHoverFrac(frac);
  };

  return (
    <div
      ref={containerRef}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        handlePointer(e);
      }}
      onPointerMove={(e) => {
        handlePointerMove(e);
        if (e.buttons === 1) handlePointer(e);
      }}
      onMouseEnter={() => setIsHovering(true)}
      onMouseLeave={() => {
        setIsHovering(false);
        setHoverFrac(null);
      }}
      style={{
        position: 'relative',
        width: '100%',
        height: '46px',
        cursor: 'pointer',
        userSelect: 'none',
        display: 'flex',
        alignItems: 'center',
        padding: '0 4px',
        touchAction: 'none'
      }}
      title="Click or drag to seek across acoustic landscape"
    >
      {/* Floating Hover Timestamp Pill */}
      {isHovering && hoverFrac !== null && duration > 0 && (
        <div
          style={{
            position: 'absolute',
            left: `${Math.max(6, Math.min(94, hoverFrac * 100))}%`,
            top: '-24px',
            transform: 'translateX(-50%)',
            padding: '2px 9px',
            borderRadius: '9999px',
            backgroundColor: 'var(--md-sys-color-primary)',
            color: 'var(--md-sys-color-on-primary)',
            fontSize: '10px',
            fontWeight: 800,
            fontVariantNumeric: 'tabular-nums',
            boxShadow: '0 4px 12px rgba(0,0,0,0.38)',
            pointerEvents: 'none',
            zIndex: 15,
            whiteSpace: 'nowrap'
          }}
        >
          {formatTime(hoverFrac * duration)}
        </div>
      )}

      <svg
        viewBox="0 0 100 60"
        preserveAspectRatio="none"
        style={{
          width: '100%',
          height: '100%',
          overflow: 'visible',
          filter: isPlaying ? 'drop-shadow(0 2px 8px rgba(0,0,0,0.25))' : 'none',
          transition: 'filter 300ms ease'
        }}
      >
        <defs>
          <linearGradient id={`topoGrad-${trackId}`} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor={accentColor} stopOpacity="0.52" />
            <stop offset="65%" stopColor={accentColor} stopOpacity="0.22" />
            <stop offset="100%" stopColor={accentColor} stopOpacity="0.04" />
          </linearGradient>

          <clipPath id={`topoClip-${trackId}`}>
            <rect ref={clipRectRef} x="0" y="0" width={`${progressFrac * 100}`} height="60" />
          </clipPath>
        </defs>

        {/* 1. Background Inactive Acoustic Landscape Body */}
        <path ref={areaBgRef} d={initialPaths.fullArea} fill="rgba(255, 255, 255, 0.08)" />

        {/* Secondary Harmonic Contour Line */}
        <path
          ref={secBgRef}
          d={initialPaths.secondaryPath}
          fill="none"
          stroke="rgba(255, 255, 255, 0.12)"
          strokeWidth="1.2"
          vectorEffect="non-scaling-stroke"
          strokeLinecap="round"
        />

        {/* Inactive Top Contour Line */}
        <path
          ref={topBgRef}
          d={initialPaths.topPath}
          fill="none"
          stroke="rgba(255, 255, 255, 0.24)"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* 2. Active Played Portion (Clipped to Current Progress) */}
        <g clipPath={`url(#topoClip-${trackId})`}>
          <path ref={areaFgRef} d={initialPaths.fullArea} fill={`url(#topoGrad-${trackId})`} />
          <path
            ref={secFgRef}
            d={initialPaths.secondaryPath}
            fill="none"
            stroke={accentColor}
            strokeOpacity="0.45"
            strokeWidth="1.4"
            vectorEffect="non-scaling-stroke"
            strokeLinecap="round"
          />
          <path
            ref={topFgRef}
            d={initialPaths.topPath}
            fill="none"
            stroke={accentColor}
            strokeWidth="2.4"
            vectorEffect="non-scaling-stroke"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      </svg>

      {/* 3. Hover Ghost Guide Line */}
      {isHovering && hoverFrac !== null && (
        <div
          style={{
            position: 'absolute',
            left: `${hoverFrac * 100}%`,
            top: '8px',
            bottom: '8px',
            width: '1.5px',
            transform: 'translateX(-50%)',
            backgroundColor: 'rgba(255, 255, 255, 0.45)',
            borderRadius: '9999px',
            pointerEvents: 'none'
          }}
        />
      )}

      {/* 4. Crisp M3 Expressive Playhead Pill Thumb (Unstretched HTML Overlay) */}
      <div
        ref={playheadRef}
        style={{
          position: 'absolute',
          left: `${progressFrac * 100}%`,
          top: '50%',
          transform: 'translate(-50%, -50%)',
          width: isHovering ? '7px' : '5px',
          height: isHovering ? '36px' : isPlaying ? '32px' : '24px',
          borderRadius: '9999px',
          backgroundColor: accentColor,
          boxShadow: isPlaying
            ? `0 0 14px ${accentColor}, 0 2px 6px rgba(0, 0, 0, 0.45)`
            : '0 2px 6px rgba(0, 0, 0, 0.35)',
          transition:
            'width 180ms var(--m3-spring-spatial-fast), height 220ms var(--m3-spring-spatial-fast), box-shadow 250ms ease',
          pointerEvents: 'none',
          zIndex: 5
        }}
      >
        {/* Subtle breathing pulse halo on the playhead thumb while playing */}
        {isPlaying && !reduceMotion && (
          <div
            ref={haloRef}
            style={{
              position: 'absolute',
              inset: '-3px',
              borderRadius: '9999px',
              border: `1.5px solid ${accentColor}`,
              opacity: 0.45,
              pointerEvents: 'none'
            }}
          />
        )}
      </div>
    </div>
  );
};
