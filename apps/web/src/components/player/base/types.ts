/**
 * The contract every player style gets from ExpandedPlayer, plus a manifest
 * describing the style to the picker.
 */
import type React from 'react';
import type { PlayerStyle, RepeatMode, TrackMetadata } from '../../../types';

export interface PlayerStyleProps {
  track: TrackMetadata;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  isLiked: boolean;
  repeatMode?: RepeatMode;
  isShuffled?: boolean;
  /** The side panel (lyrics, queue, specs) is open next to the player. */
  stageMode?: boolean;
  isWideScreen?: boolean;
  /** The lyrics are already on screen elsewhere. */
  showLyrics?: boolean;
  currentLyricLine?: string | null;
  queueCount?: number;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  onNext: () => void;
  onPrev: () => void;
  onToggleLike: () => void;
  onToggleRepeat?: () => void;
  onToggleShuffle?: () => void;
  onOpenLyrics: () => void;
  onOpenQueue: () => void;
  onOpenSpecs?: () => void;
  /** The side panel, for full-bleed styles that place it themselves. */
  aside?: React.ReactNode;
}

export interface PlayerStyleManifest {
  style: PlayerStyle;
  label: string;
  subtitle: string;
  icon: string;
  shapeName: string;
  /** Narrowest width (px) the layout is designed for. */
  minWidth: number;
  supports: { lyrics: boolean; video: boolean; miniWindow: boolean; fullscreen: boolean };
  /** How it moves, for the picker. */
  motion: string;
  isNew?: boolean;
}

export const formatTime = (secs: number): string => {
  if (!Number.isFinite(secs) || secs < 0) return '0:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
};
