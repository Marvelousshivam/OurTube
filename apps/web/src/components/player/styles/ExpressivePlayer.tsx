/**
 * Expressive: the M3 Expressive showcase. Round artwork inside a wavy
 * progress ring whose wave follows the music, an emphasized title, a large
 * play button that morphs between round (paused) and squircle (playing), and
 * a floating toolbar for like, lyrics and the queue. Every control changes
 * shape when pressed.
 */
import React, { useEffect, useState } from 'react';
import type { PlayerStyleProps } from '../base/types';
import { formatTime } from '../base/types';
import { ExpressiveButton } from '../base/ExpressiveButton';
import { WavyRing } from '../base/WavyProgress';
import { ArtistLink } from '../base/ArtistLink';
import { ensureStyles } from '../base/ensureStyles';
import { useLivePlayback } from '../base/useLivePlayback';

const CSS = `
.otx-player {
  width: 100%;
  max-width: 720px;
  margin: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 18px;
  padding: 8px 16px 24px;
  color: var(--md-sys-color-on-surface);
}
.otx-player[data-short='true'] { gap: 12px; padding: 4px 16px 16px; }
.otx-player[data-short='true'] .otx-title { -webkit-line-clamp: 1; }
.otx-art-stage { position: relative; flex: 0 0 auto; }
.otx-art {
  position: absolute;
  border-radius: 50%;
  overflow: hidden;
  background: var(--md-sys-color-surface-container-high);
  box-shadow: 0 18px 48px var(--md-sys-elevation-shadow, rgba(0,0,0,0.35));
  transition: transform 567ms var(--m3-spring-spatial-slow), box-shadow 300ms ease;
}
.otx-player[data-playing='false'] .otx-art { transform: scale(0.9); box-shadow: 0 8px 22px var(--md-sys-elevation-shadow, rgba(0,0,0,0.25)); }
.otx-art img { width: 100%; height: 100%; object-fit: cover; display: block; pointer-events: none; }
.otx-title {
  margin: 0;
  max-width: 100%;
  text-align: center;
  font-family: var(--font-display);
  font-stretch: var(--font-display-stretch, 100%);
  font-weight: var(--font-display-weight, 800);
  line-height: 1.08;
  letter-spacing: -0.01em;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  animation: otxTitleIn 567ms var(--m3-spring-spatial-default) both;
}
@keyframes otxTitleIn { from { opacity: 0; transform: translateY(10px) scale(0.98); } to { opacity: 1; transform: none; } }
.otx-artist { font-size: 16px; font-weight: 600; color: var(--md-sys-color-on-surface-variant); text-align: center; }
.otx-lyric {
  max-width: min(560px, 100%);
  padding: 8px 16px;
  border-radius: 16px;
  font-size: 14px;
  font-weight: 600;
  text-align: center;
  background: color-mix(in srgb, var(--md-sys-color-tertiary-container) 70%, transparent);
  color: var(--md-sys-color-on-tertiary-container);
  cursor: pointer;
  border: 0;
  font-family: inherit;
  animation: otxTitleIn 412ms var(--m3-spring-spatial-default) both;
}
.otx-times { display: flex; gap: 10px; align-items: baseline; font-variant-numeric: tabular-nums; font-size: 13px; font-weight: 700; color: var(--md-sys-color-on-surface-variant); }
.otx-times strong { color: var(--md-sys-color-on-surface); font-size: 15px; }
.otx-controls { display: flex; align-items: center; justify-content: center; gap: 12px; }
.otx-toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px;
  border-radius: 9999px;
  background: var(--md-sys-color-surface-container-high);
  box-shadow: 0 6px 20px var(--md-sys-elevation-shadow, rgba(0,0,0,0.25));
}
`;

/**
 * Ring size from the space left once everything else fits: the title,
 * controls and toolbar always stay on screen, and short windows (under
 * 820 px) get a tighter layout without the lyric line.
 */
function useLayout(stageMode: boolean, isWideScreen: boolean) {
  const compute = () => {
    if (typeof window === 'undefined') return { ring: 320, short: false };
    const short = window.innerHeight < 820;
    const chrome = 68 + (short ? 316 : 470);
    const byHeight = window.innerHeight - chrome;
    const byWidth = isWideScreen ? (stageMode ? 380 : 440) : window.innerWidth * 0.74;
    return { ring: Math.round(Math.max(150, Math.min(byHeight, byWidth, 440))), short };
  };
  const [layout, setLayout] = useState(compute);
  useEffect(() => {
    const onResize = () => setLayout(compute());
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stageMode, isWideScreen]);
  return layout;
}

export const ExpressivePlayer: React.FC<PlayerStyleProps> = ({
  track,
  isPlaying,
  currentTime,
  duration,
  isLiked,
  repeatMode = 'off',
  isShuffled = false,
  stageMode = false,
  isWideScreen = false,
  showLyrics = false,
  currentLyricLine,
  queueCount,
  onTogglePlay,
  onSeek,
  onNext,
  onPrev,
  onToggleLike,
  onToggleRepeat,
  onToggleShuffle,
  onOpenLyrics,
  onOpenQueue
}) => {
  ensureStyles('otx-expressive', CSS);
  const { getProgress, getLevel, reduceMotion } = useLivePlayback();
  const { ring, short } = useLayout(stageMode, isWideScreen);
  const stroke = ring > 300 ? 8 : 6;
  const gap = stroke * 2.6;
  const art = ring - stroke * 2 - gap * 2;
  const total = duration || track.duration || 0;
  const artUrl = track.highResThumbnailUrl || track.thumbnailUrl;
  const titleSize = short ? Math.round(Math.min(32, Math.max(24, ring / 9))) : Math.round(Math.min(44, Math.max(26, ring / 9)));

  return (
    <div className="otx-player" data-playing={isPlaying} data-short={short}>
      <div className="otx-art-stage" style={{ width: ring, height: ring }}>
        <div className="otx-art" data-keep-round style={{ width: art, height: art, left: (ring - art) / 2, top: (ring - art) / 2 }}>
          <img key={track.id} src={artUrl} alt="" referrerPolicy="no-referrer" draggable={false} />
        </div>
        <WavyRing
          size={ring}
          radius={ring / 2 - stroke}
          stroke={stroke}
          isPlaying={isPlaying}
          reduceMotion={reduceMotion}
          getProgress={getProgress}
          getLevel={getLevel}
          onSeekFraction={total > 0 ? (f) => onSeek(f * total) : undefined}
          redrawKey={Math.round(currentTime)}
          waves={ring > 300 ? 22 : 16}
        />
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '6px', maxWidth: '100%' }}>
        <h1 key={track.id} className="otx-title" style={{ fontSize: titleSize }} title={track.title}>
          {track.title}
        </h1>
        <div className="otx-artist"><ArtistLink track={track} /></div>
      </div>

      {!short && !showLyrics && currentLyricLine && (
        <button type="button" key={currentLyricLine} className="otx-lyric" onClick={onOpenLyrics} title="Open lyrics">
          {currentLyricLine}
        </button>
      )}

      <div className="otx-times" aria-label="Position">
        <strong>{formatTime(currentTime)}</strong>
        <span>/</span>
        <span>{formatTime(total)}</span>
      </div>

      <div className="otx-controls">
        {onToggleShuffle && (
          <ExpressiveButton
            icon="shuffle"
            label={isShuffled ? 'Shuffle on' : 'Shuffle off'}
            selected={isShuffled}
            onClick={onToggleShuffle}
            size={48}
          />
        )}
        <ExpressiveButton icon="skip_previous" label="Previous" variant="tonal" size={short ? 56 : 64} onClick={onPrev} />
        <ExpressiveButton
          icon={isPlaying ? 'pause' : 'play_arrow'}
          label={isPlaying ? 'Pause' : 'Play'}
          variant="filled"
          selected={isPlaying}
          size={short ? 72 : 88}
          width={isPlaying ? (short ? 96 : 116) : short ? 72 : 88}
          onClick={onTogglePlay}
        />
        <ExpressiveButton icon="skip_next" label="Next" variant="tonal" size={short ? 56 : 64} onClick={onNext} />
        {onToggleRepeat && (
          <ExpressiveButton
            icon={repeatMode === 'one' ? 'repeat_one' : 'repeat'}
            label={repeatMode === 'off' ? 'Repeat off' : repeatMode === 'one' ? 'Repeat one' : 'Repeat all'}
            selected={repeatMode !== 'off'}
            onClick={onToggleRepeat}
            size={48}
          />
        )}
      </div>

      <div className="otx-toolbar" role="toolbar" aria-label="Track actions">
        <ExpressiveButton
          icon="favorite"
          label={isLiked ? 'Remove like' : 'Like'}
          selected={isLiked}
          onClick={onToggleLike}
          size={44}
        />
        <ExpressiveButton icon="lyrics" label="Lyrics" selected={showLyrics} onClick={onOpenLyrics} size={44} />
        <ExpressiveButton
          icon="queue_music"
          label="Up next"
          onClick={onOpenQueue}
          size={44}
          text={queueCount ? String(queueCount) : undefined}
          width={queueCount ? 76 : 44}
        />
      </div>
    </div>
  );
};
