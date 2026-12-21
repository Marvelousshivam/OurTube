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
import { CompactIconButton, CompactPlayerCard } from '../components/player/base/CompactPlayerCard';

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

const send = (action: string, value?: number) =>
  invoke('mini_player_command', { action, value: value ?? null }).catch(() => {});

const fmt = (sec: number) => {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
};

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

  const livePosition = () => {
    const a = anchorRef.current;
    const p = a.playing && !snap.isBuffering ? a.position + (performance.now() - a.at) / 1000 : position;
    return snap.duration > 0 ? Math.min(p, snap.duration) : p;
  };

  const onSeekFraction = (fraction: number) => {
    if (!snap.duration) return;
    const target = fraction * snap.duration;
    anchorRef.current = { position: target, at: performance.now(), playing: snap.isPlaying };
    setPosition(target);
    send('seek', target);
  };

  return (
    <div className="mini-shell" data-tauri-drag-region>
      <style>{MINI_CSS}</style>
      <CompactPlayerCard
        hasTrack={snap.hasTrack}
        title={snap.title}
        artist={snap.artist}
        artworkUrl={snap.artworkUrl}
        isPlaying={snap.isPlaying}
        isBuffering={snap.isBuffering}
        isLiked={snap.isLiked}
        getProgress={() => (snap.duration > 0 ? livePosition() / snap.duration : progress)}
        timeText={`${fmt(position)}${snap.badge ? ` · ${snap.badge}` : ''}`}
        positionKey={Math.round(position)}
        onTogglePlay={() => send('toggle')}
        onPrev={() => send('previous')}
        onNext={() => send('next')}
        onToggleLike={() => send('like')}
        onSeekFraction={onSeekFraction}
        dragRegion
        actions={
          <>
            <CompactIconButton icon="open_in_full" label="Open OurTube" size={18} onClick={() => send('open')} />
            <CompactIconButton
              icon="close"
              label="Close mini player"
              size={18}
              onClick={() => invoke('mini_player_toggle').catch(() => {})}
            />
          </>
        }
      />
    </div>
  );
};

const MINI_CSS = `
:root {
  --md-sys-color-primary: #c7bfff;
  --md-sys-color-on-primary: #2f2766;
  --md-sys-color-primary-container: #463e7e;
  --md-sys-color-on-primary-container: #e4dfff;
  --md-sys-color-secondary-container: #48454e;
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
.mini-shell { height: 100%; padding: 12px; }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition-duration: 0.01ms !important; }
}
`;
