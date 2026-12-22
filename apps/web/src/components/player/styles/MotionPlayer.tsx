/**
 * Motion: the cover fills the window and moves like film, a slow pan and zoom
 * that crossfades to the next cover. Each song gets its own path.
 */
import React, { useEffect, useRef, useState } from 'react';
import type { PlayerStyleProps } from '../base/types';
import { ArtistLink } from '../base/ArtistLink';
import { ensureStyles } from '../base/ensureStyles';
import { FullBleed } from '../base/FullBleed';
import { SeekRow, Tools, Transport } from '../base/PlayerRows';
import { useLivePlayback } from '../base/useLivePlayback';
import { sizedArtwork } from '../../../api/artworkService';

const CSS = `
.otmo { background: #000; }
.otmo .otb-main { color: #fff; --md-sys-color-on-surface: #fff; --md-sys-color-primary: #fff; --md-sys-color-on-primary: #111; --md-sys-color-on-surface-variant: rgba(255,255,255,0.82); --md-sys-color-secondary-container: rgba(255,255,255,0.22); --md-sys-color-on-secondary-container: #fff; }
.otmo-film { position: absolute; inset: 0; overflow: hidden; }
.otmo-shot { position: absolute; inset: 0; animation: otmoIn 1600ms ease both; }
.otmo-shot img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; animation: otmoPan 44s ease-in-out infinite alternate; will-change: transform; }
@keyframes otmoIn { from { opacity: 0; } }
@keyframes otmoPan { from { transform: scale(var(--s0)) translate(var(--x0), var(--y0)); } to { transform: scale(var(--s1)) translate(var(--x1), var(--y1)); } }
.otmo-shade { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(0,0,0,0.5), transparent 20%, transparent 38%, rgba(0,0,0,0.72) 78%, rgba(0,0,0,0.88)); }
.otmo-text { margin-top: auto; padding-bottom: 20px; }
.otmo-text h2 { margin: 0 0 8px; font-family: var(--font-display); font-stretch: var(--font-display-stretch, 100%); font-weight: var(--font-display-weight, 850); font-size: clamp(2.2rem, 6vw, 5.4rem); line-height: 1; letter-spacing: -0.035em; text-wrap: balance; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; padding-bottom: 0.06em; }
.otmo-text p { margin: 0; font-size: clamp(16px, 1.6vw, 22px); font-weight: 600; opacity: 0.88; }
.otmo-bar { display: grid; grid-template-columns: auto minmax(120px, 1fr) auto; gap: 26px; align-items: center; }
@media (max-width: 900px) { .otmo-bar { grid-template-columns: 1fr; gap: 12px; } }
`;

/** A pan that stays inside the picture, different for each song but always the same for one. */
function path(id: string): React.CSSProperties {
  let h = 2166136261;
  for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  const pick = (shift: number, max: number) => ((((h >>> shift) & 255) / 255) * 2 - 1) * max;
  const zoomIn = h & 1;
  return {
    '--s0': zoomIn ? 1.08 : 1.32, '--s1': zoomIn ? 1.32 : 1.08,
    '--x0': `${pick(3, zoomIn ? 3 : 9)}%`, '--y0': `${pick(9, zoomIn ? 3 : 9)}%`,
    '--x1': `${pick(15, zoomIn ? 9 : 3)}%`, '--y1': `${pick(21, zoomIn ? 9 : 3)}%`
  } as React.CSSProperties;
}

export const MotionPlayer: React.FC<PlayerStyleProps> = (props) => {
  const { track, isPlaying } = props;
  ensureStyles('ot-motion', CSS);
  const { reduceMotion } = useLivePlayback();
  const src = sizedArtwork(track.highResThumbnailUrl || track.thumbnailUrl, 1200);
  // Two shots at most: the one leaving stays under the one fading in.
  const [shots, setShots] = useState([{ id: track.id, src }]);
  const timer = useRef(0);
  useEffect(() => {
    setShots((s) => (s[s.length - 1].id === track.id ? [{ id: track.id, src }] : [...s.slice(-1), { id: track.id, src }]));
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setShots((s) => s.slice(-1)), 1800);
    return () => window.clearTimeout(timer.current);
  }, [track.id, src]);

  return (
    <FullBleed
      className="otmo"
      hideAfter={4000}
      canHide={isPlaying}
      aside={props.aside}
      backdrop={
        <div aria-hidden="true">
          <div className="otmo-film">
            {shots.map((s) => (
              <div key={s.id} className="otmo-shot" style={path(s.id)}>
                <img src={s.src} alt="" referrerPolicy="no-referrer" style={reduceMotion ? { animation: 'none', transform: 'scale(1.05)' } : isPlaying ? undefined : { animationPlayState: 'paused' }} />
              </div>
            ))}
          </div>
          <div className="otmo-shade" />
        </div>
      }
      controls={
        <div className="otmo-bar">
          <Transport {...props} size={60} variant="text" />
          <SeekRow {...props} inline />
          <Tools {...props} size={42} />
        </div>
      }
    >
      <div className="otmo-text">
        <h2>{track.title}</h2>
        <p><ArtistLink track={track} /></p>
      </div>
    </FullBleed>
  );
};
