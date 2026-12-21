/**
 * Live readings for player styles that draw every frame: the true playhead
 * (not the store's ~4 Hz currentTime), the music's loudness and the
 * reduced-motion setting.
 */
import { useCallback } from 'react';
import { getLivePlayheadSnapshot } from '../../../hooks/useSmoothPlayhead';
import { liveLevel } from '../../../audio/audioBands';
import { useSettingsStore } from '../../../store/settingsStore';

export function useLivePlayback() {
  const reduceMotion = useSettingsStore((s) => s.reduceMotion);
  const getProgress = useCallback(() => getLivePlayheadSnapshot().progress, []);
  const getLevel = useCallback(() => liveLevel(), []);
  return { getProgress, getLevel, reduceMotion };
}
