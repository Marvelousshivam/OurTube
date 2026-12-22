/**
 * Cassette: the song as a tape in a deck. Tape winds from the left reel to the
 * right as it plays, and each reel turns at the speed its size calls for: the
 * smaller the pack, the faster it goes. The door swings when the song changes.
 */
import React, { useEffect, useRef } from 'react';
import type { PlayerStyleProps } from '../base/types';
import { formatTime } from '../base/types';
import { ArtistLink } from '../base/ArtistLink';
import { ensureStyles } from '../base/ensureStyles';
import { SeekRow, Tools, Transport } from '../base/PlayerRows';
import { useLivePlayback } from '../base/useLivePlayback';
import { sizedArtwork } from '../../../api/artworkService';

const HUB = 27;
const FULL = 82;
const area = FULL ** 2 - HUB ** 2;
/** Tape speed in drawing units per second (faster than life, so it reads as moving). */
const TAPE = 62;

const CSS = `
.otcs { width: 100%; height: 100%; min-height: 0; display: grid; align-content: safe center; justify-items: center; gap: clamp(10px, 3.2vh, 30px); padding: 8px 20px; box-sizing: border-box; color: var(--md-sys-color-on-surface); perspective: 1400px; }
.otcs-deck { width: min(620px, 100%, calc((100vh - 385px) * 1.42)); padding: 22px 22px 16px; box-sizing: border-box; border-radius: 34px; background: var(--md-sys-color-surface-container-high); box-shadow: 0 24px 60px var(--md-sys-elevation-shadow, rgba(0,0,0,0.3)); }
.otcs-door { transform-origin: 50% 100%; animation: otcsDoor 760ms var(--m3-spring-spatial-default, cubic-bezier(0.2, 0.9, 0.3, 1)) both; }
@keyframes otcsDoor { from { transform: rotateX(-58deg); opacity: 0; } 45% { opacity: 1; } }
.otcs[data-still='true'] .otcs-door { animation: none; }
.otcs svg { width: 100%; display: block; }
.otcs-count { display: flex; justify-content: space-between; align-items: center; padding: 14px 8px 0; font-size: 13px; font-weight: 600; color: var(--md-sys-color-on-surface-variant); }
.otcs-count b { font: 700 17px/1 ui-monospace, 'Cascadia Mono', Consolas, monospace; letter-spacing: 0.08em; padding: 7px 10px; border-radius: 8px; background: var(--md-sys-color-surface-container-lowest, #000); color: var(--md-sys-color-primary); }
.otcs-side { width: min(560px, 100%); display: flex; flex-direction: column; gap: 12px; }
`;

const Reel: React.FC<{ x: number; pack: React.RefObject<SVGCircleElement | null>; hub: React.RefObject<SVGGElement | null> }> = ({ x, pack, hub }) => (
  <g transform={`translate(${x} 176)`}>
    <circle ref={pack} r={HUB} fill="#241510" stroke="#6b4a3a" strokeWidth="1.5" />
    <circle r={HUB} fill="#f4f1ea" />
    <g ref={hub}>
      <circle r={17} fill="#2a2725" />
      {[0, 60, 120, 180, 240, 300].map((a) => (
        <rect key={a} x={-3} y={-20} width={6} height={9} rx={1.5} fill="#f4f1ea" transform={`rotate(${a})`} />
      ))}
    </g>
  </g>
);

export const CassettePlayer: React.FC<PlayerStyleProps> = (props) => {
  const { track, isPlaying, currentTime } = props;
  ensureStyles('ot-cassette', CSS);
  const { getProgress, reduceMotion } = useLivePlayback();
  const packs = [useRef<SVGCircleElement>(null), useRef<SVGCircleElement>(null)];
  const hubs = [useRef<SVGGElement>(null), useRef<SVGGElement>(null)];
  const playing = useRef(isPlaying);
  playing.current = isPlaying;

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let speed = playing.current && !reduceMotion ? 1 : 0;
    const angle = [0, 40];
    const frame = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const target = playing.current && !reduceMotion ? 1 : 0;
      speed += (target - speed) * (1 - Math.exp(-7 * dt));
      if (Math.abs(target - speed) < 0.01) speed = target;
      const p = Math.min(1, Math.max(0, getProgress() || 0));
      [1 - p, p].forEach((share, i) => {
        // The tape's area is fixed; it only moves from one side to the other.
        const r = Math.sqrt(HUB ** 2 + area * share);
        angle[i] = (angle[i] - (TAPE / r) * (180 / Math.PI) * speed * dt) % 360;
        packs[i].current?.setAttribute('r', r.toFixed(2));
        hubs[i].current?.setAttribute('transform', `rotate(${angle[i].toFixed(1)})`);
      });
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduceMotion, getProgress]);

  const art = sizedArtwork(track.highResThumbnailUrl || track.thumbnailUrl, 544);
  const fit = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
  return (
    <div className="otcs" data-still={reduceMotion}>
      <div className="otcs-deck">
        <div key={track.id} className="otcs-door">
          <svg viewBox="0 0 560 340" role="img" aria-label={`Cassette: ${track.title} by ${track.artist}`}>
            <defs>
              <clipPath id="otcs-label"><rect x="34" y="28" width="492" height="222" rx="16" /></clipPath>
              <clipPath id="otcs-win"><rect x="190" y="136" width="180" height="80" rx="12" /></clipPath>
              <linearGradient id="otcs-shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#000" stopOpacity="0" /><stop offset="1" stopColor="#000" stopOpacity="0.35" /></linearGradient>
            </defs>
            <rect x="6" y="6" width="548" height="328" rx="24" fill="#35312f" />
            <rect x="6" y="6" width="548" height="328" rx="24" fill="none" stroke="#fff" strokeOpacity="0.14" strokeWidth="2" />
            {[[24, 24], [536, 24], [24, 316], [536, 316]].map(([x, y]) => (
              <g key={`${x}${y}`} transform={`translate(${x} ${y})`}><circle r="5.5" fill="#1b1918" /><path d="M-3 0h6M0-3v6" stroke="#77706b" strokeWidth="1.3" /></g>
            ))}
            {/* Label: the cover across it, with a paper strip to write on */}
            <g clipPath="url(#otcs-label)">
              <image href={art} x="34" y="-107" width="492" height="492" preserveAspectRatio="xMidYMid slice" />
              <rect x="34" y="28" width="492" height="222" fill="url(#otcs-shade)" />
              <rect x="50" y="42" width="460" height="62" rx="8" fill="#f8f4ea" />
            </g>
            <text x="66" y="69" fontSize="21" fontWeight="750" fill="#1d1a18" style={{ fontFamily: 'var(--font-body)' }}>{fit(track.title, 36)}</text>
            <text x="66" y="92" fontSize="15" fontWeight="550" fill="#6a625b" style={{ fontFamily: 'var(--font-body)' }}>{fit(track.artist, 46)}</text>
            <text x="494" y="82" fontSize="30" fontWeight="900" textAnchor="end" fill="var(--md-sys-color-primary)">A</text>
            {/* Window with the tape behind it, and the hubs in front */}
            <rect x="100" y="122" width="360" height="108" rx="54" fill="#35312f" />
            <g clipPath="url(#otcs-win)"><rect x="190" y="136" width="180" height="80" fill="#8d7f70" /></g>
            <g clipPath="url(#otcs-reels)"><Reel x={164} pack={packs[0]} hub={hubs[0]} /><Reel x={396} pack={packs[1]} hub={hubs[1]} /></g>
            <clipPath id="otcs-reels"><rect x="190" y="136" width="180" height="80" rx="12" /><circle cx="164" cy="176" r="31" /><circle cx="396" cy="176" r="31" /></clipPath>
            <rect x="190" y="136" width="180" height="80" rx="12" fill="none" stroke="#fff" strokeOpacity="0.2" strokeWidth="2" />
            <path d="M206 146l40-0-34 60h-6z" fill="#fff" opacity="0.07" />
            {/* Bottom of the shell */}
            <path d="M118 334l18-66h288l18 66z" fill="#2a2725" stroke="#fff" strokeOpacity="0.1" />
            {[172, 226, 334, 388].map((x) => <circle key={x} cx={x} cy="306" r={x === 172 || x === 388 ? 9 : 6} fill="#151312" />)}
          </svg>
        </div>
        <div className="otcs-count"><span><ArtistLink track={track} />{track.album ? ` · ${track.album}` : ''}</span><b>{formatTime(currentTime).padStart(5, '0')}</b></div>
      </div>
      <div className="otcs-side">
        <SeekRow {...props} />
        <Transport {...props} size={66} />
        <Tools {...props} />
      </div>
    </div>
  );
};
