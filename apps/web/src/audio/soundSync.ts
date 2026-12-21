/**
 * Keeps the native engine's equalizer and output device in step with the
 * settings (desktop only). The <audio> path's equalizer follows the settings
 * itself (audioBands.ts).
 */
import { invoke } from '@tauri-apps/api/core';
import { isDesktopApp } from '../api/desktop';
import { currentEqProfile, useSettingsStore } from '../store/settingsStore';
import { autoPreampDb, isActive } from './eq';

export interface OutputDevice {
  id: string;
  name: string;
  isDefault: boolean;
}

function pushEq(): void {
  const p = currentEqProfile();
  invoke('dsp_set_eq', {
    settings: {
      enabled: isActive(p),
      gainsDb: p.gains,
      preampDb: isActive(p) ? autoPreampDb(p.gains) : 0
    }
  }).catch(() => {});
}

function pushDevice(): void {
  invoke('dac_set_output_device', { deviceId: useSettingsStore.getState().outputDeviceId }).catch(() => {});
}

let started = false;

export function startSoundSync(): void {
  if (started || !isDesktopApp()) return;
  started = true;
  pushEq();
  pushDevice();
  useSettingsStore.subscribe((state, prev) => {
    if (state.outputDeviceId !== prev.outputDeviceId) {
      pushDevice();
      pushEq();
    } else if (state.eqProfiles !== prev.eqProfiles) {
      pushEq();
    }
  });
}

/** Playback devices from Windows (desktop app only). */
export async function listOutputDevices(): Promise<OutputDevice[]> {
  if (!isDesktopApp()) return [];
  try {
    return await invoke<OutputDevice[]>('audio_output_devices');
  } catch {
    return [];
  }
}
