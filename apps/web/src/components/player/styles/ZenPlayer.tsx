/**
 * Zen: fields of the song's own colours drifting very slowly behind one line
 * of text. Nothing bounces, and the controls stay out of sight until you move.
 */
import React from 'react';
import type { PlayerStyleProps } from '../base/types';
import { ArtistLink } from '../base/ArtistLink';
import { ensureStyles } from '../base/ensureStyles';
import { FullBleed } from '../base/FullBleed';
import { SeekRow, Tools, Transport } from '../base/PlayerRows';
import { useLivePlayback } from '../base/useLivePlayback';

const CSS = `
.otz { background: var(--md-sys-color-surface); color: var(--md-sys-color-on-surface); --theme-color-duration: 2400ms; }
.otz-sky { position: absolute; inset: -20%; filter: blur(90px); }
.otz-sky i { position: absolute; width: 62%; aspect-ratio: 1.15; border-radius: 50%; opacity: 0.85; transition: background-color 3s ease; animation: otzDrift 110s ease-in-out infinite alternate; }
.otz-sky i:nth-child(1) { left: -4%; top: -14%; background: var(--md-sys-color-primary-container); }
.otz-sky i:nth-child(2) { right: -8%; top: 4%; background: var(--md-sys-color-tertiary-container); animation-duration: 140s; animation-direction: alternate-reverse; }
.otz-sky i:nth-child(3) { left: 16%; bottom: -24%; background: var(--md-sys-color-secondary-container); animation-duration: 170s; }
.otz-sky[data-still='true'] i { animation: none; }
@keyframes otzDrift { from { transform: translate(-9%, -6%) scale(1); } 50% { transform: translate(12%, 9%) scale(1.18); } to { transform: translate(-2%, 14%) scale(0.92); } }
.otz-line { margin: auto; text-align: center; max-width: 100%; animation: otzIn 2400ms ease both; }
@keyframes otzIn { from { opacity: 0; } }
.otz-line h2 { margin: 0 0 14px; font-family: var(--font-display); font-weight: 300; font-stretch: 100%; font-size: clamp(1.8rem, 4.4vw, 4rem); line-height: 1.12; letter-spacing: -0.02em; text-wrap: balance; }
.otz-line p { margin: 0; font-size: 17px; font-weight: 400; opacity: 0.75; }
.otz-bar { --md-sys-color-secondary-container: color-mix(in srgb, var(--md-sys-color-on-surface) 20%, transparent); --md-sys-color-on-secondary-container: var(--md-sys-color-on-surface); width: min(620px, 100%); margin: 0 auto; display: flex; flex-direction: column; gap: 12px; }
`;

export const ZenPlayer: React.FC<PlayerStyleProps> = (props) => {
  const { track, isPlaying, currentLyricLine } = props;
  ensureStyles('ot-zen', CSS);
  const { reduceMotion } = useLivePlayback();
  return (
    <FullBleed
      className="otz"
      hideAfter={2500}
      canHide={isPlaying}
      aside={props.aside}
      backdrop={<div className="otz-sky" data-still={reduceMotion} aria-hidden="true"><i /><i /><i /></div>}
      controls={
        <div className="otz-bar">
          <SeekRow {...props} />
          <Transport {...props} size={58} variant="text" />
          <Tools {...props} size={42} />
        </div>
      }
    >
      <div key={track.id} className="otz-line">
        <h2>{track.title}</h2>
        <p>{currentLyricLine || <ArtistLink track={track} />}</p>
      </div>
    </FullBleed>
  );
};
