/**
 * The rows most styles share: previous / play / next, and the row of like,
 * shuffle, repeat, lyrics and queue. Styles choose size and layout, not
 * behaviour, so every style offers the same controls with the same labels.
 */
import React from 'react';
import { ExpressiveButton } from './ExpressiveButton';
import { WavyBar } from './WavyProgress';
import { useLivePlayback } from './useLivePlayback';
import { formatTime, type PlayerStyleProps } from './types';

export const Transport: React.FC<Pick<PlayerStyleProps, 'isPlaying' | 'onTogglePlay' | 'onNext' | 'onPrev'> & { size?: number; variant?: 'tonal' | 'text' }> = ({
  isPlaying,
  onTogglePlay,
  onNext,
  onPrev,
  size = 72,
  variant = 'tonal'
}) => {
  const side = Math.round(size * 0.76);
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
      <ExpressiveButton icon="skip_previous" label="Previous" variant={variant} size={side} onClick={onPrev} />
      <ExpressiveButton
        icon={isPlaying ? 'pause' : 'play_arrow'}
        label={isPlaying ? 'Pause' : 'Play'}
        variant="filled"
        size={size}
        width={isPlaying ? Math.round(size * 1.4) : size}
        selected={isPlaying}
        onClick={onTogglePlay}
      />
      <ExpressiveButton icon="skip_next" label="Next" variant={variant} size={side} onClick={onNext} />
    </div>
  );
};

export const Tools: React.FC<
  Pick<PlayerStyleProps, 'isLiked' | 'isShuffled' | 'repeatMode' | 'onToggleLike' | 'onToggleShuffle' | 'onToggleRepeat' | 'onOpenLyrics' | 'onOpenQueue' | 'queueCount'> & {
    size?: number;
    style?: React.CSSProperties;
  }
> = ({ isLiked, isShuffled, repeatMode = 'off', onToggleLike, onToggleShuffle, onToggleRepeat, onOpenLyrics, onOpenQueue, queueCount, size = 44, style }) => (
  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, ...style }}>
    <ExpressiveButton icon="favorite" label={isLiked ? 'Unlike' : 'Like'} selected={isLiked} size={size} onClick={onToggleLike} />
    {onToggleShuffle && <ExpressiveButton icon="shuffle" label="Shuffle" selected={Boolean(isShuffled)} size={size} onClick={onToggleShuffle} />}
    {onToggleRepeat && (
      <ExpressiveButton
        icon={repeatMode === 'one' ? 'repeat_one' : 'repeat'}
        label={repeatMode === 'off' ? 'Repeat off' : repeatMode === 'one' ? 'Repeat one' : 'Repeat all'}
        selected={repeatMode !== 'off'}
        size={size}
        onClick={onToggleRepeat}
      />
    )}
    <ExpressiveButton icon="lyrics" label="Lyrics" size={size} onClick={onOpenLyrics} />
    <ExpressiveButton icon="queue_music" label={queueCount ? `Queue (${queueCount})` : 'Queue'} size={size} onClick={onOpenQueue} />
  </div>
);

/** The wavy seek bar with the times under it, or beside it. */
export const SeekRow: React.FC<Pick<PlayerStyleProps, 'track' | 'isPlaying' | 'currentTime' | 'duration' | 'onSeek'> & { inline?: boolean }> = ({
  track,
  isPlaying,
  currentTime,
  duration,
  onSeek,
  inline
}) => {
  const { getProgress, getLevel, reduceMotion } = useLivePlayback();
  const total = duration || track.duration || 0;
  const time: React.CSSProperties = { fontSize: 12.5, fontWeight: 600, fontVariantNumeric: 'tabular-nums', opacity: 0.8 };
  const bar = (
    <WavyBar
      isPlaying={isPlaying}
      reduceMotion={reduceMotion}
      getProgress={getProgress}
      getLevel={getLevel}
      onSeekFraction={total > 0 ? (f) => onSeek(f * total) : undefined}
      redrawKey={`${track.id}-${isPlaying ? '' : Math.round(currentTime)}`}
    />
  );
  return inline ? (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%' }}>
      <span style={time}>{formatTime(currentTime)}</span>
      <div style={{ flex: 1, minWidth: 60 }}>{bar}</div>
      <span style={time}>{formatTime(total)}</span>
    </div>
  ) : (
    <div style={{ width: '100%' }}>
      {bar}
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 2 }}>
        <span style={time}>{formatTime(currentTime)}</span>
        <span style={time}>{formatTime(total)}</span>
      </div>
    </div>
  );
};

/** Keyboard and screen-reader props for a seek surface a style draws itself. */
export function seekProps(currentTime: number, duration: number, onSeek: (t: number) => void) {
  return {
    role: 'slider',
    tabIndex: 0,
    'aria-label': 'Position in the song',
    'aria-valuemin': 0,
    'aria-valuemax': Math.round(duration),
    'aria-valuenow': Math.round(currentTime),
    'aria-valuetext': `${formatTime(currentTime)} of ${formatTime(duration)}`,
    onKeyDown: (e: React.KeyboardEvent) => {
      const step = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5 }[e.key];
      const to = e.key === 'Home' ? 0 : step === undefined ? null : Math.max(0, Math.min(duration, currentTime + step));
      if (to === null) return;
      e.preventDefault();
      e.stopPropagation();
      onSeek(to);
    }
  } as const;
}
