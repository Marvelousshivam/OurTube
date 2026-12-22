/**
 * Poster: a gig poster set in one enormous variable font. The title is fitted
 * to the space it has, and its weight rises and falls with the music. Each
 * word keeps the width of its heaviest weight, so nothing reflows as it moves.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PlayerStyleProps } from '../base/types';
import { ArtistLink } from '../base/ArtistLink';
import { ensureStyles } from '../base/ensureStyles';
import { SeekRow, Tools, Transport } from '../base/PlayerRows';
import { useLivePlayback } from '../base/useLivePlayback';
import { handleArtworkError, sizedArtwork } from '../../../api/artworkService';

const LIGHT = 420;
const HEAVY = 1000;

const CSS = `
.otpo { width: 100%; height: 100%; min-height: 0; box-sizing: border-box; padding: clamp(12px, 2.4vh, 28px) clamp(18px, 3vw, 44px); display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(240px, 0.8fr); grid-template-rows: minmax(0, 1fr) auto; gap: clamp(14px, 3vh, 34px) clamp(20px, 3.4vw, 56px); color: var(--md-sys-color-on-surface); max-width: 1500px; margin: 0 auto; }
.otpo-title { min-width: 0; min-height: 0; position: relative; }
.otpo-title h2 { position: absolute; inset: 0; margin: 0; display: flex; flex-wrap: wrap; align-content: flex-start; gap: 0 0.2em; font-family: 'Roboto Flex', var(--font-display); font-stretch: 84%; letter-spacing: -0.045em; line-height: 0.88; color: var(--md-sys-color-primary); font-weight: ${HEAVY}; }
.otpo-title h2 span { display: inline-block; overflow: visible; white-space: nowrap; }
.otpo-art { min-height: 0; display: flex; flex-direction: column; align-items: flex-end; gap: 16px; }
.otpo-art img { width: 100%; max-height: 100%; min-height: 0; flex: 0 1 auto; aspect-ratio: 3 / 4; object-fit: cover; border-radius: 0 0 0 38%; }
.otpo[data-shape='1'] .otpo-art img { border-radius: 50% 50% 0 0; }
.otpo[data-shape='2'] .otpo-art img { border-radius: 38% 0 38% 0; }
.otpo-by { display: flex; flex-direction: column; gap: 4px; font-size: clamp(18px, 2vw, 28px); font-weight: 750; line-height: 1.15; min-width: 0; }
.otpo-by small { font-size: 0.6em; font-weight: 550; color: var(--md-sys-color-on-surface-variant); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.otpo-foot { grid-column: 1 / -1; display: grid; grid-template-columns: minmax(180px, 0.8fr) minmax(0, 1.4fr) auto auto; gap: 14px 30px; align-items: center; padding-top: 18px; border-top: 3px solid var(--md-sys-color-on-surface); }
.otpo[data-narrow='true'] { grid-template-columns: 1fr; grid-template-rows: minmax(0, 1fr) minmax(0, 0.8fr) auto; }
.otpo[data-narrow='true'] .otpo-art { align-items: stretch; }
.otpo[data-narrow='true'] .otpo-art img { aspect-ratio: auto; height: 100%; }
.otpo[data-narrow='true'] .otpo-foot { grid-template-columns: 1fr; justify-items: center; }
.otpo[data-narrow='true'] .otpo-foot > * { width: 100%; }
`;

export const PosterPlayer: React.FC<PlayerStyleProps> = (props) => {
  const { track, isPlaying } = props;
  ensureStyles('ot-poster', CSS);
  const { getLevel, reduceMotion } = useLivePlayback();
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const playing = useRef(isPlaying);
  playing.current = isPlaying;
  const [narrow, setNarrow] = useState(false);
  // Longer titles read better without "(feat. …)" at this size; it stays in the label.
  const shown = track.title.replace(/\s*[([](?:feat|ft|with|official|lyric|audio|from)\b[^)\]]*[)\]]/gi, '').trim() || track.title;

  useLayoutEffect(() => {
    const el = box.current;
    const h = heading.current;
    if (!el || !h) return;
    const fit = () => {
      setNarrow((root.current?.clientWidth ?? 1000) < 820);
      const words = [...h.children] as HTMLElement[];
      words.forEach((w) => (w.style.width = ''));
      h.style.fontWeight = String(HEAVY);
      h.style.height = 'auto';
      const { clientWidth: W, clientHeight: H } = el;
      if (!W || !H) return;
      let lo = 20;
      let hi = Math.min(420, H);
      const fits = (px: number) => {
        h.style.fontSize = `${px}px`;
        return h.scrollHeight <= H && words.every((w) => w.scrollWidth <= W);
      };
      while (hi - lo > 1.5) {
        const mid = (lo + hi) / 2;
        if (fits(mid)) lo = mid;
        else hi = mid;
      }
      h.style.fontSize = `${lo}px`;
      // Hold each word at its heaviest width.
      const widths = words.map((w) => Math.ceil(w.getBoundingClientRect().width));
      words.forEach((w, i) => (w.style.width = `${widths[i]}px`));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    document.fonts?.ready.then(fit).catch(() => {});
    return () => ro.disconnect();
  }, [shown, narrow]);

  useEffect(() => {
    const h = heading.current;
    if (!h) return;
    if (reduceMotion) {
      h.style.fontWeight = '900';
      return;
    }
    let raf = 0;
    let last = performance.now();
    let weight = 760;
    let drawn = 0;
    // Loudness is relative: a quiet song should move the letters as much as a loud one.
    let floor = 0.2;
    let ceil = 0.6;
    const frame = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const level = playing.current ? getLevel() : null;
      if (level !== null) {
        floor += (level - floor) * (level < floor ? 0.2 : 0.15 * dt);
        ceil += (level - ceil) * (level > ceil ? 0.2 : 0.15 * dt);
      }
      const x = level === null ? 0.55 : Math.min(1, Math.max(0, (level - floor) / Math.max(0.08, ceil - floor)));
      const target = LIGHT + (HEAVY - LIGHT) * x;
      weight += (target - weight) * (1 - Math.exp(-(target > weight ? 16 : 5) * dt));
      if (Math.abs(weight - drawn) > 4) {
        drawn = weight;
        h.style.fontWeight = String(Math.round(weight));
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [reduceMotion, getLevel, shown]);

  // One of three crops, the same each time for the same song.
  const shape = [...track.id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 7) % 3;
  return (
    <div ref={root} className="otpo" data-shape={shape} data-narrow={narrow}>
      <div ref={box} className="otpo-title">
        <h2 ref={heading} aria-label={track.title}>
          {shown.split(/\s+/).map((w, i) => (
            <span key={`${i}${w}`} aria-hidden="true">{w}</span>
          ))}
        </h2>
      </div>
      <div className="otpo-art">
        <img src={sizedArtwork(track.highResThumbnailUrl || track.thumbnailUrl, 720)} alt="" data-keep-round referrerPolicy="no-referrer" onError={handleArtworkError} />
      </div>
      <div className="otpo-foot">
        <div className="otpo-by">
          <ArtistLink track={track} />
          {track.album && <small>{track.album}</small>}
        </div>
        <SeekRow {...props} />
        <Transport {...props} size={62} />
        <Tools {...props} size={42} />
      </div>
    </div>
  );
};
