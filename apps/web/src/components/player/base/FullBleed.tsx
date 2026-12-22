/**
 * Frame for styles that fill the window: a backdrop to the edges, content over
 * it, controls that fade when nothing moves, and room for the side panel.
 */
import React, { useEffect, useState } from 'react';
import { ensureStyles } from './ensureStyles';

const CSS = `
.otb { position: fixed; inset: 0; z-index: 0; overflow: hidden; }
.otb[data-idle='true'] { cursor: none; }
.otb-in { position: absolute; inset: calc(72px + var(--titlebar-h, 0px)) 0 0 0; display: flex; gap: 32px; padding: 0 clamp(24px, 5vw, 72px) clamp(20px, 4vh, 40px); box-sizing: border-box; }
.otb-main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
.otb-controls { transition: opacity 500ms ease, transform 600ms ease; }
.otb[data-idle='true'] .otb-controls:not(:focus-within) { opacity: 0; transform: translateY(14px); }
.otb-aside { width: min(400px, 36vw); flex: none; min-height: 0; padding: 20px; box-sizing: border-box; border-radius: 28px; background: color-mix(in srgb, var(--md-sys-color-surface) 88%, transparent); color: var(--md-sys-color-on-surface); }
`;

export const FullBleed: React.FC<{
  backdrop: React.ReactNode;
  controls: React.ReactNode;
  children: React.ReactNode;
  aside?: React.ReactNode;
  /** Controls hide after this long without input (ms). */
  hideAfter: number;
  canHide: boolean;
  style?: React.CSSProperties;
  className?: string;
}> = ({ backdrop, controls, children, aside, hideAfter, canHide, style, className = '' }) => {
  ensureStyles('ot-full-bleed', CSS);
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    let timer = 0;
    const wake = () => {
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), hideAfter);
    };
    wake();
    const events = ['pointermove', 'pointerdown', 'keydown'] as const;
    events.forEach((e) => window.addEventListener(e, wake));
    return () => {
      window.clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, wake));
    };
  }, [hideAfter]);
  return (
    <div className={`otb ${className}`} data-idle={idle && canHide && !aside} style={style}>
      {backdrop}
      <div className="otb-in">
        <div className="otb-main">
          {children}
          <div className="otb-controls">{controls}</div>
        </div>
        {aside && <aside className="otb-aside">{aside}</aside>}
      </div>
    </div>
  );
};
