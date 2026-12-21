/**
 * The desktop mini player: a small always-on-top window (mini.html).
 *
 * It holds no player of its own. The main window sends `player-snapshot`
 * events (see api/desktopShell.ts) and this window sends commands back through
 * the Rust `mini_player_command`. Between snapshots the position is advanced
 * locally so the progress bar moves smoothly.
 */
import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import type { MiniPlayerSnapshot } from '../api/desktopShell';

const EMPTY: MiniPlayerSnapshot = {
  hasTrack: false,
  title: '',
  artist: '',
  artworkUrl: null,
  isPlaying: false,
  isBuffering: false,
  position: 0,
  duration: 0,
  isLiked: false,
  badge: null,
  colors: {}
};

// M3 Expressive spatial spring (stiffness 800, damping ratio 0.6) baked into a
// CSS linear() curve, so the play button's shape morph overshoots a little and
// settles like the rest of the app's motion.
const SPRING_FAST =
  'linear(0, 0.33 8%, 0.75 18%, 1.04 30%, 1.13 38%, 1.1 46%, 1.02 58%, 0.98 70%, 1 85%, 1)';

const send = (action: string, value?: number) =>
  invoke('mini_player_command', { action, value: value ?? null }).catch(() => {});

const fmt = (sec: number) => {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
};

const IconButton: React.FC<{
  icon: string;
  label: string;
  onClick: () => void;
  filled?: boolean;
  size?: number;
}> = ({ icon, label, onClick, filled, size = 22 }) => (
  <button
    type="button"
    className="mini-icon-button"
    aria-label={label}
    title={label}
    onClick={onClick}
  >
    <span
      className="material-symbols-rounded"
      style={{
        fontSize: size,
        fontVariationSettings: `'FILL' ${filled ? 1 : 0}, 'wght' 500`
      }}
    >
      {icon}
    </span>
  </button>
);

export const MiniPlayerWindow: React.FC = () => {
  const [snap, setSnap] = useState<MiniPlayerSnapshot>(EMPTY);
  const [position, setPosition] = useState(0);
  const anchorRef = useRef({ position: 0, at: performance.now(), playing: false });

  useEffect(() => {
    const off = listen<MiniPlayerSnapshot>('player-snapshot', (e) => {
      const next = e.payload;
      anchorRef.current = { position: next.position, at: performance.now(), playing: next.isPlaying };
      setPosition(next.position);
      setSnap(next);
    });
    // Ask the main window for the current state once the listener is up.
    off.then(() => emitTo('main', 'mini-ready').catch(() => {}));
    return () => {
      off.then((u) => u()).catch(() => {});
    };
  }, []);

  // Advance the progress bar locally between snapshots.
  useEffect(() => {
    if (!snap.isPlaying || snap.isBuffering) return;
    const id = window.setInterval(() => {
      const a = anchorRef.current;
      if (!a.playing) return;
      const p = a.position + (performance.now() - a.at) / 1000;
      setPosition(snap.duration > 0 ? Math.min(p, snap.duration) : p);
    }, 250);
    return () => window.clearInterval(id);
  }, [snap.isPlaying, snap.isBuffering, snap.duration]);

  // Match the main window's artwork colours.
  useEffect(() => {
    const root = document.documentElement;
    for (const [name, value] of Object.entries(snap.colors)) root.style.setProperty(name, value);
  }, [snap.colors]);

  const progress = snap.duration > 0 ? Math.min(1, position / snap.duration) : 0;

  const onSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!snap.duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const target = ratio * snap.duration;
    anchorRef.current = { position: target, at: performance.now(), playing: snap.isPlaying };
    setPosition(target);
    send('seek', target);
  };

  return (
    <div className="mini-shell" data-tauri-drag-region>
      <style>{MINI_CSS}</style>

      <div className="mini-art" data-tauri-drag-region>
        {snap.artworkUrl ? (
          <img src={snap.artworkUrl} alt="" draggable={false} referrerPolicy="no-referrer" />
        ) : (
          <span className="material-symbols-rounded" style={{ fontSize: 36 }}>
            music_note
          </span>
        )}
      </div>

      <div className="mini-body" data-tauri-drag-region>
        <div className="mini-top" data-tauri-drag-region>
          <div className="mini-text" data-tauri-drag-region>
            <div className="mini-title" title={snap.title} data-tauri-drag-region>
              {snap.hasTrack ? snap.title : 'Nothing playing'}
            </div>
            <div className="mini-artist" data-tauri-drag-region>
              {snap.hasTrack ? snap.artist : 'Pick something in OurTube'}
            </div>
          </div>
          <div className="mini-window-actions">
            <IconButton icon="open_in_full" label="Open OurTube" size={18} onClick={() => send('open')} />
            <IconButton
              icon="close"
              label="Close mini player"
              size={18}
              onClick={() => invoke('mini_player_toggle').catch(() => {})}
            />
          </div>
        </div>

        <div className="mini-controls">
          <IconButton
            icon="favorite"
            label={snap.isLiked ? 'Remove like' : 'Like'}
            filled={snap.isLiked}
            size={20}
            onClick={() => send('like')}
          />
          <IconButton icon="skip_previous" label="Previous" filled onClick={() => send('previous')} />
          <button
            type="button"
            className={`mini-play ${snap.isPlaying ? 'is-playing' : ''}`}
            aria-label={snap.isPlaying ? 'Pause' : 'Play'}
            title={snap.isPlaying ? 'Pause' : 'Play'}
            onClick={() => send('toggle')}
            disabled={!snap.hasTrack}
          >
            <span
              className="material-symbols-rounded"
              style={{ fontSize: 26, fontVariationSettings: "'FILL' 1, 'wght' 600" }}
            >
              {snap.isBuffering ? 'progress_activity' : snap.isPlaying ? 'pause' : 'play_arrow'}
            </span>
          </button>
          <IconButton icon="skip_next" label="Next" filled onClick={() => send('next')} />
          <span className="mini-time">
            {fmt(position)}
            {snap.badge ? ` · ${snap.badge}` : ''}
          </span>
        </div>

        <div
          className="mini-progress"
          role="slider"
          aria-label="Seek"
          aria-valuemin={0}
          aria-valuemax={Math.round(snap.duration)}
          aria-valuenow={Math.round(position)}
          onClick={onSeek}
        >
          <div className="mini-progress-track" />
          <div className="mini-progress-fill" style={{ transform: `scaleX(${progress})` }} />
          <div className="mini-progress-thumb" style={{ left: `${progress * 100}%` }} />
        </div>
      </div>
    </div>
  );
};

const MINI_CSS = `
:root {
  --md-sys-color-primary: #c7bfff;
  --md-sys-color-on-primary: #2f2766;
  --md-sys-color-primary-container: #463e7e;
  --md-sys-color-on-primary-container: #e4dfff;
  --md-sys-color-surface: #141318;
  --md-sys-color-surface-container: #201f25;
  --md-sys-color-surface-container-high: #2b292f;
  --md-sys-color-on-surface: #e6e1e9;
  --md-sys-color-on-surface-variant: #c9c5d0;
  --md-sys-color-outline-variant: #48454e;
}
* { box-sizing: border-box; }
html, body, #mini-root { margin: 0; height: 100%; overflow: hidden; user-select: none; }
body {
  background: var(--md-sys-color-surface-container);
  color: var(--md-sys-color-on-surface);
  font-family: 'Roboto Flex', system-ui, sans-serif;
  transition: background-color 400ms ease, color 400ms ease;
}
.mini-shell { height: 100%; display: flex; gap: 12px; padding: 12px; align-items: stretch; }
.mini-art {
  flex: 0 0 auto; aspect-ratio: 1; height: 100%;
  border-radius: 22px; overflow: hidden;
  background: var(--md-sys-color-primary-container);
  color: var(--md-sys-color-on-primary-container);
  display: flex; align-items: center; justify-content: center;
}
.mini-art img { width: 100%; height: 100%; object-fit: cover; pointer-events: none; }
.mini-body { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; justify-content: space-between; }
.mini-top { display: flex; align-items: flex-start; gap: 4px; }
.mini-text { flex: 1 1 auto; min-width: 0; }
.mini-title { font-size: 14px; font-weight: 700; line-height: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mini-artist { font-size: 12px; line-height: 16px; color: var(--md-sys-color-on-surface-variant); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mini-window-actions { display: flex; gap: 2px; margin: -4px -4px 0 0; }
.mini-controls { display: flex; align-items: center; gap: 4px; }
.mini-icon-button {
  width: 32px; height: 32px; border: 0; padding: 0; border-radius: 16px;
  display: inline-flex; align-items: center; justify-content: center;
  background: transparent; color: var(--md-sys-color-on-surface); cursor: pointer;
  transition: background-color 150ms ease, border-radius 260ms ${SPRING_FAST}, transform 260ms ${SPRING_FAST};
}
.mini-icon-button:hover { background: color-mix(in srgb, var(--md-sys-color-on-surface) 10%, transparent); }
.mini-icon-button:active { transform: scale(0.9); border-radius: 10px; }
.mini-play {
  width: 44px; height: 40px; border: 0; padding: 0; cursor: pointer;
  border-radius: 20px;
  background: var(--md-sys-color-primary); color: var(--md-sys-color-on-primary);
  display: inline-flex; align-items: center; justify-content: center;
  transition: border-radius 320ms ${SPRING_FAST}, width 320ms ${SPRING_FAST}, transform 220ms ${SPRING_FAST}, background-color 300ms ease;
}
.mini-play.is-playing { border-radius: 12px; width: 52px; }
.mini-play:active { transform: scale(0.92); border-radius: 8px; }
.mini-play:disabled { opacity: 0.5; cursor: default; }
.mini-play .material-symbols-rounded { transition: transform 260ms ${SPRING_FAST}; }
.mini-time { margin-left: auto; font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--md-sys-color-on-surface-variant); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mini-progress { position: relative; height: 16px; cursor: pointer; }
.mini-progress-track, .mini-progress-fill {
  position: absolute; left: 0; right: 0; top: 6px; height: 4px; border-radius: 2px;
}
.mini-progress-track { background: var(--md-sys-color-outline-variant); }
.mini-progress-fill { background: var(--md-sys-color-primary); transform-origin: left center; transition: transform 250ms linear; }
.mini-progress-thumb {
  position: absolute; top: 2px; width: 4px; height: 12px; margin-left: -2px; border-radius: 2px;
  background: var(--md-sys-color-primary); transition: left 250ms linear, height 200ms ${SPRING_FAST}, top 200ms ${SPRING_FAST};
}
.mini-progress:hover .mini-progress-thumb { height: 16px; top: 0; }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition-duration: 0.01ms !important; }
}
`;
