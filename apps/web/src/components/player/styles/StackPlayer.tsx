/**
 * Stack: the queue as a pile of covers. Throw the top one left for the next
 * song or right for the previous one; a slow drag springs back. The covers
 * underneath are what plays next, and clicking one jumps to it.
 */
import React, { useEffect, useLayoutEffect, useRef } from 'react';
import type { PlayerStyleProps } from '../base/types';
import { ArtistLink } from '../base/ArtistLink';
import { ensureStyles } from '../base/ensureStyles';
import { SeekRow, Tools, Transport } from '../base/PlayerRows';
import { useLivePlayback } from '../base/useLivePlayback';
import { handleArtworkError, sizedArtwork } from '../../../api/artworkService';
import { usePlayerStore } from '../../../store/playerStore';

const DEPTH = 4;
/** Past this far (share of the card) or this fast (px/ms) a throw counts. */
const FAR = 0.38;
const FAST = 0.55;

const CSS = `
.otsk { width: 100%; height: 100%; min-height: 0; display: grid; align-content: safe center; justify-items: center; gap: clamp(12px, 2.4vh, 28px); padding: 12px 20px; box-sizing: border-box; color: var(--md-sys-color-on-surface); }
.otsk-pile { position: relative; --pile: clamp(120px, min(100vh - 505px, 78vw), 420px); width: var(--pile); aspect-ratio: 1; margin-bottom: calc(var(--pile) * 0.17); }
@media (max-height: 720px) { .otsk { gap: 8px; padding-block: 4px; } .otsk-pile { --pile: clamp(120px, min(100vh - 425px, 78vw), 420px); } .otsk-text h2 { font-size: 1.35rem; -webkit-line-clamp: 1; } .otsk-text { gap: 2px; } .otsk-card { border-radius: 24px; } }
.otsk-card { position: absolute; inset: 0; border: 0; padding: 0; border-radius: 36px; overflow: hidden; background: var(--md-sys-color-surface-container-high); box-shadow: 0 18px 44px var(--md-sys-elevation-shadow, rgba(0,0,0,0.3)); cursor: pointer; transition: transform 520ms var(--m3-spring-spatial-default, cubic-bezier(0.2, 0.9, 0.3, 1)), opacity 300ms ease; }
.otsk-card img { width: 100%; height: 100%; object-fit: cover; display: block; pointer-events: none; user-select: none; }
.otsk-card::after { content: ''; position: absolute; inset: 0; background: var(--md-sys-color-surface); opacity: var(--fade, 0); transition: opacity 400ms ease; pointer-events: none; }
.otsk-top { cursor: grab; touch-action: pan-y; }
.otsk-top:active { cursor: grabbing; }
.otsk-text { text-align: center; width: min(640px, 100%); display: flex; flex-direction: column; gap: 6px; }
.otsk-text h2 { margin: 0; font-family: var(--font-display); font-stretch: var(--font-display-stretch, 100%); font-weight: var(--font-display-weight, 800); font-size: clamp(1.5rem, 3vw, 2.4rem); line-height: 1.1; letter-spacing: -0.02em; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.otsk-text p { margin: 0; font-size: 16px; font-weight: 600; color: var(--md-sys-color-on-surface-variant); }
.otsk-side { width: min(520px, 100%); display: flex; flex-direction: column; gap: clamp(4px, 1.4vh, 12px); }
`;

const rest = (i: number) => `translateY(${i * 10}%) scale(${1 - i * 0.085}) rotate(${i === 0 ? 0 : i % 2 ? 1.6 : -1.3}deg)`;

export const StackPlayer: React.FC<PlayerStyleProps> = (props) => {
  const { track, onNext, onPrev, onTogglePlay } = props;
  ensureStyles('ot-stack', CSS);
  const { reduceMotion } = useLivePlayback();
  const queue = usePlayerStore((s) => s.queue);
  const queueIndex = usePlayerStore((s) => s.queueIndex);
  const top = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ x: number; y: number; dx: number; t: number; v: number; moved: boolean } | null>(null);
  const leaving = useRef(false);

  const cards = [track, ...queue.slice(queueIndex + 1, queueIndex + DEPTH).map((e) => e.track)];

  // A new top card takes its resting place; the thrown one is gone with its key.
  useLayoutEffect(() => {
    leaving.current = false;
    const el = top.current;
    if (el) {
      el.style.transition = '';
      el.style.transform = rest(0);
    }
  }, [track.id]);

  const fling = (dir: 1 | -1, v = 1.4) => {
    const el = top.current;
    if (!el || leaving.current) return;
    if (dir === 1 && queueIndex <= 0) return settle();
    leaving.current = true;
    const act = dir === -1 ? onNext : onPrev;
    if (reduceMotion) return act();
    const ms = Math.min(340, Math.max(160, 420 / Math.max(0.6, v)));
    el.style.transition = `transform ${ms}ms cubic-bezier(0.3, 0.6, 0.6, 1)`;
    el.style.transform = `translateX(${dir * window.innerWidth * 0.75}px) rotate(${dir * 24}deg)`;
    window.setTimeout(() => {
      act();
      // Previous can restart the same song: bring the card back then.
      window.setTimeout(() => leaving.current && ((leaving.current = false), settle()), 500);
    }, ms * 0.7);
  };
  const settle = () => {
    const el = top.current;
    if (!el) return;
    el.style.transition = '';
    el.style.transform = rest(0);
  };
  useEffect(() => () => void (drag.current = null), []);

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || leaving.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, dx: 0, t: e.timeStamp, v: 0, moved: false };
    e.currentTarget.style.transition = 'none';
  };
  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dt = Math.max(1, e.timeStamp - d.t);
    d.v = d.v * 0.6 + ((dx - d.dx) / dt) * 0.4;
    d.dx = dx;
    d.t = e.timeStamp;
    if (Math.abs(dx) > 5) d.moved = true;
    const pull = dx > 0 && queueIndex <= 0 ? dx * 0.25 : dx;
    e.currentTarget.style.transform = `translate(${pull}px, ${(e.clientY - d.y) * 0.12}px) rotate(${pull * 0.045}deg)`;
  };
  const onPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const width = e.currentTarget.offsetWidth;
    // A pause before letting go cancels the throw.
    const v = e.timeStamp - d.t > 90 ? 0 : d.v;
    if (Math.abs(d.dx) > width * FAR || (Math.abs(v) > FAST && Math.sign(v) === Math.sign(d.dx) && Math.abs(d.dx) > 30)) fling(d.dx > 0 ? 1 : -1, Math.abs(v));
    else settle();
    // The click that follows a drag is not a click.
    window.setTimeout(() => (drag.current = null), 0);
  };

  return (
    <div className="otsk">
      <div className="otsk-pile">
        {cards
          .map((t, i) => {
            const isTop = i === 0;
            const entry = isTop ? null : queue[queueIndex + i];
            return (
              <button
                key={isTop ? `top-${t.id}` : (entry?.entryId ?? t.id)}
                ref={isTop ? top : undefined}
                type="button"
                data-art-shape
                className={`otsk-card${isTop ? ' otsk-top' : ''}`}
                aria-label={isTop ? `${t.title}. Play or pause. Drag left for the next song.` : `Skip to ${t.title}`}
                style={{ zIndex: DEPTH - i, transform: rest(i), '--fade': isTop ? 0 : i * 0.17 } as React.CSSProperties}
                {...(isTop
                  ? {
                      onPointerDown,
                      onPointerMove,
                      onPointerUp,
                      onPointerCancel: () => { drag.current = null; settle(); },
                      onClick: () => !drag.current?.moved && onTogglePlay(),
                      onKeyDown: (e: React.KeyboardEvent) => {
                        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                        e.preventDefault();
                        e.stopPropagation();
                        fling(e.key === 'ArrowRight' ? -1 : 1);
                      }
                    }
                  : { onClick: () => entry && void usePlayerStore.getState().jumpToQueueIndex(queueIndex + i) })}
              >
                <img src={sizedArtwork(t.highResThumbnailUrl || t.thumbnailUrl, 720)} alt="" draggable={false} referrerPolicy="no-referrer" onError={handleArtworkError} />
              </button>
            );
          })
          .reverse()}
      </div>
      <div className="otsk-text">
        <h2>{track.title}</h2>
        <p><ArtistLink track={track} /></p>
      </div>
      <div className="otsk-side">
        <SeekRow {...props} />
        <Transport {...props} onNext={() => fling(-1)} size={66} />
        <Tools {...props} />
      </div>
    </div>
  );
};
