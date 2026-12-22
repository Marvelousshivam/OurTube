/**
 * The desktop window's own title bar: back and forward, a strip to drag the
 * window by, and minimise / maximise / close. It has no background, so the
 * theme (or Mica) runs to the top edge of the window.
 *
 * It sets --titlebar-h on the page; full-window screens leave that much room
 * at the top. Hidden (height 0) on the web, in full screen, and when the user
 * chose the normal Windows title bar.
 */
import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isDesktopApp } from '../../api/desktop';
import { useSettingsStore } from '../../store/settingsStore';
import { usePlayerStore } from '../../store/playerStore';
import { goBack, goForward, useRouter } from '../../navigation/router';
import { ensureStyles } from '../player/base/ensureStyles';

const HEIGHT = 34;

const CSS = `
.ot-tb { position: fixed; inset: 0 0 auto 0; height: ${HEIGHT}px; z-index: 20000; display: flex; align-items: stretch; user-select: none; -webkit-user-select: none; color: var(--titlebar-fg, var(--md-sys-color-on-surface)); }
.ot-tb[data-on-dark='true'] { color: #fff; }
.ot-tb[data-focused='false'] { opacity: 0.6; }
.ot-tb-nav { display: flex; align-items: center; gap: 2px; padding-left: 8px; }
.ot-tb-nav button { width: 30px; height: 26px; border: 0; border-radius: 13px; background: transparent; color: inherit; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; transition: background-color 120ms ease, opacity 120ms ease; }
.ot-tb-nav button:hover:not(:disabled) { background: color-mix(in srgb, currentColor 12%, transparent); }
.ot-tb-nav button:disabled { opacity: 0.35; cursor: default; }
.ot-tb-nav .material-symbols-rounded { font-size: 18px; }
.ot-tb-title { display: flex; align-items: center; padding: 0 10px; font-size: 12px; font-weight: 600; min-width: 0; flex: 1; opacity: 0.85; }
.ot-tb-title span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; }
.ot-tb-win { display: flex; }
.ot-tb-win button { width: 46px; border: 0; background: transparent; color: inherit; cursor: default; display: inline-flex; align-items: center; justify-content: center; transition: background-color 100ms ease; }
.ot-tb-win button:hover { background: color-mix(in srgb, currentColor 11%, transparent); }
.ot-tb-win button.ot-tb-close:hover { background: #c42b1c; color: #fff; }
.ot-tb button:focus-visible { outline: 2px solid var(--md-sys-color-primary); outline-offset: -3px; }
.ot-tb svg { width: 10px; height: 10px; fill: none; stroke: currentColor; stroke-width: 1; }
`;

export const TitleBar: React.FC = () => {
  const wanted = useSettingsStore((s) => s.customTitleBar);
  const [fullscreen, setFullscreen] = useState(() => Boolean(document.fullscreenElement));
  const visible = isDesktopApp() && wanted && !fullscreen;

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  useEffect(() => {
    document.documentElement.style.setProperty('--titlebar-h', visible ? `${HEIGHT}px` : '0px');
  }, [visible]);

  // The native bar comes and goes with the setting (Rust applies it at start).
  useEffect(() => {
    if (isDesktopApp()) invoke('shell_set_custom_title_bar', { enabled: wanted }).catch(() => {});
  }, [wanted]);

  return visible ? <Bar /> : null;
};

const Bar: React.FC = () => {
  ensureStyles('ot-title-bar', CSS);
  const index = useRouter((r) => r.index);
  const maxIndex = useRouter((r) => r.maxIndex);
  const [maximized, setMaximized] = useState(false);
  const [focused, setFocused] = useState(true);
  const track = usePlayerStore((s) => s.currentTrack);
  const expanded = usePlayerStore((s) => s.isExpanded);
  // Stage and Motion are dark in every theme.
  const onDark = usePlayerStore((s) => s.isExpanded && (s.playerStyle === 'STAGE' || s.playerStyle === 'MOTION') && s.playbackMode !== 'video');

  useEffect(() => {
    const win = getCurrentWindow();
    let alive = true;
    const sync = () => win.isMaximized().then((m) => alive && setMaximized(Boolean(m))).catch(() => {});
    sync();
    const offs = [win.onResized(sync), win.onFocusChanged(({ payload }) => alive && setFocused(payload))];
    return () => {
      alive = false;
      offs.forEach((p) => p.then((off) => off()).catch(() => {}));
    };
  }, []);

  const act = (action: 'minimize' | 'maximize' | 'close') => () => invoke('shell_window', { action }).catch(() => {});

  return (
    <div className="ot-tb" data-on-dark={onDark} data-focused={focused} data-tauri-drag-region>
      <div className="ot-tb-nav">
        <button type="button" aria-label="Back" title="Back (Alt+←)" disabled={index === 0 && !expanded} onClick={goBack}>
          <span className="material-symbols-rounded" aria-hidden="true">arrow_back</span>
        </button>
        <button type="button" aria-label="Forward" title="Forward (Alt+→)" disabled={index >= maxIndex} onClick={goForward}>
          <span className="material-symbols-rounded" aria-hidden="true">arrow_forward</span>
        </button>
      </div>
      <div className="ot-tb-title" data-tauri-drag-region>
        <span>{track && !expanded ? `${track.title} · ${track.artist}` : 'OurTube'}</span>
      </div>
      <div className="ot-tb-win">
        <button type="button" aria-label="Minimise" onClick={act('minimize')}>
          <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M0 5.5h10" /></svg>
        </button>
        <button type="button" aria-label={maximized ? 'Restore' : 'Maximise'} onClick={act('maximize')}>
          <svg viewBox="0 0 10 10" aria-hidden="true">
            {maximized ? <path d="M.5 2.5h7v7h-7zM2.5 2.5v-2h7v7h-2" /> : <path d="M.5.5h9v9h-9z" />}
          </svg>
        </button>
        <button type="button" className="ot-tb-close" aria-label="Close" onClick={act('close')}>
          <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M0 0l10 10M10 0L0 10" /></svg>
        </button>
      </div>
    </div>
  );
};
