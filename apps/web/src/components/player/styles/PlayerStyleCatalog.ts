import type { PlayerStyleManifest } from '../base/types';

/** Kept for older imports. */
export type PlayerStyleInfo = PlayerStyleManifest;

const ALL = { lyrics: true, video: false, miniWindow: false, fullscreen: true };

export const PLAYER_STYLE_CATALOG: PlayerStyleManifest[] = [
  {
    style: 'EXPRESSIVE',
    label: 'Expressive',
    subtitle: 'Wavy progress ring around the art, morphing controls, floating toolbar',
    icon: 'auto_awesome',
    shapeName: 'circle',
    minWidth: 360,
    supports: ALL,
    motion: 'Every control morphs on press; the ring waves with the music',
    isNew: true
  },
  {
    style: 'STAGE',
    label: 'Stage',
    subtitle: 'Full-screen synced lyrics over drifting, blurred artwork',
    icon: 'mic_external_on',
    shapeName: 'stage',
    minWidth: 600,
    supports: { lyrics: true, video: false, miniWindow: false, fullscreen: true },
    motion: 'Active line grows, others blur; controls fade after 3 s',
    isNew: true
  },
  {
    style: 'COMPACT',
    label: 'Compact',
    subtitle: 'The mini player, large: art, title, wavy bar, three buttons',
    icon: 'view_compact',
    shapeName: 'pill',
    minWidth: 320,
    supports: { lyrics: false, video: false, miniWindow: true, fullscreen: false },
    motion: 'Scrolling title, play button morph',
    isNew: true
  },
  {
    style: 'EDITORIAL',
    label: 'Editorial',
    subtitle: 'Two-tone magazine layout with serif spread',
    icon: 'newspaper',
    shapeName: 'flower',
    minWidth: 360,
    supports: ALL,
    motion: 'Spring transitions'
  },
  {
    style: 'CLASSIC',
    label: 'Classic',
    subtitle: 'Tactile circular scrubber with morphing controls',
    icon: 'play_circle',
    shapeName: 'circle',
    minWidth: 360,
    supports: ALL,
    motion: 'Spring transitions'
  },
  {
    style: 'BENTO',
    label: 'Bento',
    subtitle: 'Squishy grid of flat tonal tiles with physical mass',
    icon: 'grid_view',
    shapeName: 'cookie',
    minWidth: 360,
    supports: ALL,
    motion: 'Spring transitions'
  },
  {
    style: 'CANVAS',
    label: 'Canvas',
    subtitle: 'Full-bleed edge-sampled immersion',
    icon: 'wallpaper',
    shapeName: 'gem',
    minWidth: 360,
    supports: ALL,
    motion: 'Spring transitions'
  },
  {
    style: 'GESTURE',
    label: 'Gesture',
    subtitle: 'Swipeable expansive artwork carousel',
    icon: 'swipe_right',
    shapeName: 'pill',
    minWidth: 360,
    supports: ALL,
    motion: 'Spring transitions'
  },
  {
    style: 'HERO',
    label: 'Hero',
    subtitle: 'Full-bleed cover over tonal deck with morphing disc',
    icon: 'stars',
    shapeName: 'hero',
    minWidth: 360,
    supports: ALL,
    motion: 'Spring transitions'
  },
  {
    style: 'MORPH',
    label: 'Morph',
    subtitle: 'Animated organic shape with wavy progress ring',
    icon: 'blur_on',
    shapeName: 'blob',
    minWidth: 360,
    supports: ALL,
    motion: 'Spring transitions'
  },
  {
    style: 'DIAL',
    label: 'Dial',
    subtitle: '360° precision radial chronograph gauge',
    icon: 'speed',
    shapeName: 'dial',
    minWidth: 360,
    supports: ALL,
    motion: 'Spring transitions'
  }
];
