import { usePlayerStore } from '../store/playerStore';

export interface LivePlayheadSnapshot {
  time: number;
  duration: number;
  progress: number;
  moving: boolean;
}

/**
 * Returns the true 60fps playhead timestamp without forcing React re-renders.
 *
 * Priority order:
 * 1. In Video mode: reads `<video>` directly from the DOM.
 * 2. In HTML5 Music mode: reads `<audio data-ourtube-primary-audio="true">` directly when it owns playback.
 * 3. In Desktop DAC Bit-Perfect mode (where `<audio>` has no `src`): interpolates smoothly
 *    from Rust `dac-state` ticks (`currentTime` + `lastProgressAt` * `playbackSpeed`),
 *    freezing immediately when paused or buffering.
 */
export function getLivePlayheadSnapshot(nowMs: number = typeof performance !== 'undefined' ? performance.now() : 0): LivePlayheadSnapshot {
  const store = usePlayerStore.getState();
  const duration = store.duration || store.currentTrack?.duration || store.currentVideo?.duration || 0;

  if (typeof document !== 'undefined') {
    if (store.playbackMode === 'video') {
      const videoEl = document.querySelector<HTMLVideoElement>('video');
      if (videoEl && videoEl.src) {
        const t = videoEl.currentTime || 0;
        const d = (videoEl.duration && Number.isFinite(videoEl.duration) ? videoEl.duration : duration) || 0;
        const moving = Boolean(store.isPlaying && !videoEl.paused && !videoEl.ended && !videoEl.seeking && !store.isBuffering);
        return {
          time: t,
          duration: d,
          progress: d > 0 ? Math.max(0, Math.min(1, t / d)) : 0,
          moving
        };
      }
    } else {
      const audioEl = document.querySelector<HTMLAudioElement>('audio[data-ourtube-primary-audio="true"]');
      if (audioEl && audioEl.src) {
        const t = audioEl.currentTime || 0;
        const d = (audioEl.duration && Number.isFinite(audioEl.duration) ? audioEl.duration : duration) || 0;
        const moving = Boolean(store.isPlaying && !audioEl.paused && !audioEl.ended && !store.isBuffering);
        return {
          time: t,
          duration: d,
          progress: d > 0 ? Math.max(0, Math.min(1, t / d)) : 0,
          moving
        };
      }
    }
  }

  // Fallback & Desktop WASAPI DAC path: interpolate between Rust `dac-state` ticks
  const moving = Boolean(store.isPlaying && !store.isBuffering);
  let t = store.currentTime || 0;
  if (moving && store.lastProgressAt > 0) {
    const dtSec = Math.max(0, Math.min(0.6, (nowMs - store.lastProgressAt) / 1000));
    t = t + dtSec * (store.playbackSpeed || 1);
    if (duration > 0) {
      t = Math.min(duration, t);
    }
  }

  return {
    time: t,
    duration,
    progress: duration > 0 ? Math.max(0, Math.min(1, t / duration)) : 0,
    moving
  };
}
