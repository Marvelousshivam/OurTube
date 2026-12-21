/**
 * Compact: the small player (art, scrolling title, wavy bar, three buttons),
 * shown large in the full player. The desktop mini window always uses the
 * same card.
 */
import React from 'react';
import type { PlayerStyleProps } from '../base/types';
import { formatTime } from '../base/types';
import { CompactPlayerCard } from '../base/CompactPlayerCard';
import { ExpressiveButton } from '../base/ExpressiveButton';
import { useLivePlayback } from '../base/useLivePlayback';
import { usePlayerStore } from '../../../store/playerStore';

export const CompactPlayer: React.FC<PlayerStyleProps> = ({
  track,
  isPlaying,
  currentTime,
  duration,
  isLiked,
  isWideScreen,
  showLyrics,
  currentLyricLine,
  onTogglePlay,
  onSeek,
  onNext,
  onPrev,
  onToggleLike,
  onOpenLyrics,
  onOpenQueue
}) => {
  const { getProgress, getLevel, reduceMotion } = useLivePlayback();
  const isBuffering = usePlayerStore((s) => s.isBuffering);
  const total = duration || track.duration || 0;
  const scale = isWideScreen ? 1.55 : 1.15;

  return (
    <div
      style={{
        width: '100%',
        maxWidth: `${Math.round(380 * scale)}px`,
        margin: 'auto',
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
        padding: '16px'
      }}
    >
      <div
        style={{
          height: `${Math.round(132 * scale)}px`,
          padding: `${Math.round(12 * scale)}px`,
          borderRadius: `${Math.round(30 * scale)}px`,
          background: 'var(--md-sys-color-surface-container)',
          boxShadow: '0 12px 36px var(--md-sys-elevation-shadow, rgba(0,0,0,0.3))'
        }}
      >
        <CompactPlayerCard
          hasTrack
          title={track.title}
          artist={track.artist}
          artworkUrl={track.highResThumbnailUrl || track.thumbnailUrl}
          isPlaying={isPlaying}
          isBuffering={isBuffering}
          isLiked={isLiked}
          getProgress={getProgress}
          getLevel={getLevel}
          reduceMotion={reduceMotion}
          timeText={formatTime(currentTime)}
          positionKey={Math.round(currentTime)}
          scale={scale}
          onTogglePlay={onTogglePlay}
          onPrev={onPrev}
          onNext={onNext}
          onToggleLike={onToggleLike}
          onSeekFraction={total > 0 ? (f) => onSeek(f * total) : undefined}
        />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
        <ExpressiveButton icon="lyrics" label="Lyrics" selected={showLyrics} size={44} onClick={onOpenLyrics} />
        <ExpressiveButton icon="queue_music" label="Up next" size={44} onClick={onOpenQueue} />
      </div>
      {!showLyrics && currentLyricLine && (
        <div
          style={{
            textAlign: 'center',
            fontSize: '14px',
            fontWeight: 600,
            color: 'var(--md-sys-color-on-surface-variant)'
          }}
        >
          {currentLyricLine}
        </div>
      )}
    </div>
  );
};
