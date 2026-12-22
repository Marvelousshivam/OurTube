import { create } from 'zustand';
import { PlayerStyle } from '../types';
import { PaletteStyle, AppPalette, APP_PALETTES } from '../theme/ColorPalettes';
import {
  THEME_PRESETS,
  bundleFromPreset,
  loadStoredBundle,
  presetById,
  sanitizeBundle,
  storeBundle,
  type ThemeBundle
} from '../theme/themeBundle';
import { applyTheme } from '../theme/themeEngine';
import { FLAT_PROFILE, deviceKey, sanitizeProfile, type EqProfile } from '../audio/eq';
import { usePlayerStore } from './playerStore';
import { useTasteStore } from './tasteStore';
import { clearLosslessCache, type LosslessAddonConfig } from '../api/losslessAddon';

export type ThemeMode = 'system' | 'light' | 'dark' | 'amoled';
export type AudioStreamQuality = 'high' | 'normal' | 'saver';
export type HomeLayoutMode = 'spotlight' | 'classic';
export type DiscordStatus = 'disconnected' | 'connecting' | 'connected' | 'broadcasting' | 'idle';

export interface DiscordUser {
  id: string;
  name: string;
  username: string;
  avatarUrl: string | null;
}

export interface SettingsState {
  // Appearance
  themeMode: ThemeMode;
  /** The theme: colour source, contrast, shape, type, motion, surface, icons. */
  themeBundle: ThemeBundle;
  selectedPaletteId: string;
  paletteStyle: PaletteStyle;
  playerStyle: PlayerStyle;
  ambientBackground: boolean;
  ambientIntensity: number; // 0.2 to 1.0
  reduceMotion: boolean;
  bottomEqualizer: boolean;

  // Playback & Audio Quality
  audioQuality: AudioStreamQuality;
  videoQuality: 'auto' | '1080p' | '720p' | '480p';
  crossfadeEnabled: boolean;
  crossfadeDuration: number; // in seconds, 1 to 12
  autoLoadQueue: boolean;
  saveListeningHistory: boolean;
  audioNormalization: boolean;

  // Lossless Extensions & DAC Bit-Perfect
  losslessEnabled: boolean;
  losslessAddons: LosslessAddonConfig[];
  dacBitPerfectExclusive: boolean;
  /** Desktop: closing the window hides it to the tray and keeps playing. */
  closeToTray: boolean;
  /** Desktop: OurTube's own title bar instead of the Windows one. */
  customTitleBar: boolean;
  /** Desktop: when Windows starts the app at sign-in, stay in the tray. */
  startInTray: boolean;
  /** Desktop: shortcuts that work in any app. Only keys the user changed are stored. */
  hotkeysEnabled: boolean;
  hotkeys: Partial<Record<string, string>>;
  /** Output device for the native engine (null = the Windows default). */
  outputDeviceId: string | null;
  /** Exclusive (bit-perfect) or shared, per device id ('default' for the Windows default). */
  deviceModes: Record<string, 'exclusive' | 'shared'>;
  /** Equalizer settings per device ('default' for the Windows default). */
  eqProfiles: Record<string, EqProfile>;
  /** Play the next track straight after this one, with no gap. */
  gapless: boolean;
  rzZombieTracker: string;

  // Discord Rich Presence
  discordRpcEnabled: boolean;
  discordShowElapsed: boolean;
  discordShowArtwork: boolean;
  discordShowButtons: boolean;
  discordIncognito: boolean;
  discordStatus: DiscordStatus;
  discordUser: DiscordUser | null;
  discordConnected: boolean;
  discordGateway: 'off' | 'connecting' | 'ready' | 'error';
  discordProblem: string | null;
  discordActivityType: 'listening' | 'playing' | 'watching' | 'competing';
  discordOnlineStatus: 'online' | 'idle' | 'dnd' | 'invisible';
  discordActivityName: string;
  discordUseDetails: boolean;
  discordButton1Visible: boolean;
  discordButton1Text: string;
  discordButton2Visible: boolean;
  discordButton2Text: string;

  // Content & Identity
  homeLayoutMode: HomeLayoutMode;
  filterExplicit: boolean;
  incognitoSession: boolean;

  // Actions
  setThemeMode: (mode: ThemeMode) => void;
  /** Changes part of the theme bundle; the result becomes a custom theme. */
  updateThemeBundle: (patch: Partial<ThemeBundle>) => void;
  /** Switches to a preset theme (and its light/dark mode, if it has one). */
  applyThemePreset: (presetId: string) => void;
  /** Replaces the whole bundle (an imported theme). */
  setThemeBundle: (bundle: ThemeBundle) => void;
  setSelectedPaletteId: (paletteId: string) => void;
  setPaletteStyle: (style: PaletteStyle) => void;
  setPlayerStyle: (style: PlayerStyle) => void;
  setAmbientBackground: (enabled: boolean) => void;
  setAmbientIntensity: (intensity: number) => void;
  setReduceMotion: (reduce: boolean) => void;
  setBottomEqualizer: (enabled: boolean) => void;

  setAudioQuality: (quality: AudioStreamQuality) => void;
  setVideoQuality: (quality: 'auto' | '1080p' | '720p' | '480p') => void;
  setCrossfadeEnabled: (enabled: boolean) => void;
  setCrossfadeDuration: (seconds: number) => void;
  setAutoLoadQueue: (enabled: boolean) => void;
  setSaveListeningHistory: (enabled: boolean) => void;
  setAudioNormalization: (enabled: boolean) => void;

  setLosslessEnabled: (enabled: boolean) => void;
  addLosslessAddon: (addon: LosslessAddonConfig) => void;
  removeLosslessAddon: (id: string) => void;
  toggleLosslessAddon: (id: string) => void;
  setDacBitPerfectExclusive: (enabled: boolean) => void;
  setCloseToTray: (enabled: boolean) => void;
  setCustomTitleBar: (enabled: boolean) => void;
  setStartInTray: (enabled: boolean) => void;
  setHotkeysEnabled: (enabled: boolean) => void;
  /** null = back to the default, '' = no shortcut. */
  setHotkey: (action: string, keys: string | null) => void;
  setOutputDevice: (deviceId: string | null) => void;
  setDeviceMode: (deviceId: string | null, mode: 'exclusive' | 'shared') => void;
  /** Changes the equalizer of the current output device. */
  setEqProfile: (profile: EqProfile) => void;
  setGapless: (enabled: boolean) => void;

  setDiscordRpcEnabled: (enabled: boolean) => void;
  setDiscordShowElapsed: (show: boolean) => void;
  setDiscordShowArtwork: (show: boolean) => void;
  setDiscordShowButtons: (show: boolean) => void;
  setDiscordIncognito: (incognito: boolean) => void;
  setDiscordStatus: (status: DiscordStatus) => void;
  setDiscordUser: (user: DiscordUser | null) => void;
  setDiscordConnected: (connected: boolean) => void;
  setDiscordGateway: (gateway: 'off' | 'connecting' | 'ready' | 'error', problem?: string | null) => void;
  setDiscordActivityType: (type: 'listening' | 'playing' | 'watching' | 'competing') => void;
  setDiscordOnlineStatus: (status: 'online' | 'idle' | 'dnd' | 'invisible') => void;
  setDiscordActivityName: (name: string) => void;
  setDiscordUseDetails: (useDetails: boolean) => void;
  setDiscordButton1Visible: (visible: boolean) => void;
  setDiscordButton1Text: (text: string) => void;
  setDiscordButton2Visible: (visible: boolean) => void;
  setDiscordButton2Text: (text: string) => void;

  setHomeLayoutMode: (mode: HomeLayoutMode) => void;
  setFilterExplicit: (filter: boolean) => void;
  setIncognitoSession: (incognito: boolean) => void;

  getStorageEstimate: () => Promise<{ usedMb: string; quotaMb: string }>;
  clearLocalCache: () => Promise<boolean>;
  exportUserData: () => void;
  importUserData: (file: File) => Promise<boolean>;

  resetToDefaults: () => void;
}

const getStored = <T>(key: string, fallback: T): T => {
  if (typeof window === 'undefined') return fallback;
  try {
    const val = localStorage.getItem(key);
    if (val === null) return fallback;
    return JSON.parse(val);
  } catch {
    return fallback;
  }
};

const setStored = <T>(key: string, value: T): void => {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn(`[SettingsStore] Failed to store ${key}:`, err);
  }
};

function getOrCreateTracker(): string {
  if (typeof window === 'undefined') return '';
  let token = localStorage.getItem('ourtube_rz_tracker');
  if (!token || token.length < 32) {
    const bytes = new Uint8Array(24);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < 24; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    token = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('ourtube_rz_tracker', token);
  }
  return token;
}

const initialReduceMotion = getStored<boolean>('koda_reduce_motion', false);
if (typeof document !== 'undefined') {
  document.documentElement.setAttribute('data-reduce-motion', String(initialReduceMotion));
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  // Appearance Defaults
  themeMode: getStored<ThemeMode>('koda_theme_mode', 'dark'),
  themeBundle: loadStoredBundle(),
  selectedPaletteId: localStorage.getItem('koda_selected_palette') || 'electric',
  paletteStyle: loadStoredBundle().scheme,
  playerStyle: (localStorage.getItem('koda_player_style') as PlayerStyle) || 'EXPRESSIVE',
  ambientBackground: localStorage.getItem('koda_ambient_bg') !== 'false',
  ambientIntensity: getStored<number>('koda_ambient_intensity', 0.8),
  reduceMotion: initialReduceMotion,
  bottomEqualizer: localStorage.getItem('koda_bottom_equalizer') !== 'false',

  // Playback Defaults
  audioQuality: getStored<AudioStreamQuality>('koda_audio_quality', 'high'),
  videoQuality: getStored<'auto' | '1080p' | '720p' | '480p'>('koda_video_quality', 'auto'),
  crossfadeEnabled: getStored<boolean>('koda_crossfade_enabled', true),
  crossfadeDuration: getStored<number>('koda_crossfade_duration', 3),
  autoLoadQueue: getStored<boolean>('koda_auto_load_queue', true),
  saveListeningHistory: getStored<boolean>('koda_save_history', true),
  audioNormalization: getStored<boolean>('koda_audio_normalization', false),

  // Lossless Extensions & DAC Bit-Perfect
  losslessEnabled: getStored<boolean>('ourtube_lossless_enabled', true),
  losslessAddons: getStored<LosslessAddonConfig[]>('ourtube_lossless_addons', []),
  dacBitPerfectExclusive: getStored<boolean>('ourtube_dac_exclusive', false),
  closeToTray: getStored<boolean>('ourtube_close_to_tray', true),
  customTitleBar: getStored<boolean>('ourtube_custom_title_bar', true),
  startInTray: getStored<boolean>('ourtube_start_in_tray', true),
  hotkeysEnabled: getStored<boolean>('ourtube_hotkeys_enabled', false),
  hotkeys: getStored<Partial<Record<string, string>>>('ourtube_hotkeys', {}),
  outputDeviceId: getStored<string | null>('ourtube_output_device', null),
  deviceModes: getStored<Record<string, 'exclusive' | 'shared'>>('ourtube_device_modes', {}),
  eqProfiles: Object.fromEntries(
    Object.entries(getStored<Record<string, unknown>>('ourtube_eq_profiles', {})).map(([k, v]) => [k, sanitizeProfile(v)])
  ),
  gapless: getStored<boolean>('ourtube_gapless', true),
  rzZombieTracker: getOrCreateTracker(),

  // Discord Defaults
  discordRpcEnabled: getStored<boolean>('koda_discord_rpc_enabled', true),
  discordShowElapsed: getStored<boolean>('koda_discord_show_elapsed', true),
  discordShowArtwork: getStored<boolean>('koda_discord_show_artwork', true),
  discordShowButtons: getStored<boolean>('koda_discord_show_buttons', true),
  discordIncognito: getStored<boolean>('koda_discord_incognito', false),
  discordStatus: getStored<boolean>('koda_discord_rpc_enabled', true) ? 'idle' : 'disconnected',
  discordUser: null,
  discordConnected: false,
  discordGateway: 'off',
  discordProblem: null,
  discordActivityType: getStored<'listening' | 'playing' | 'watching' | 'competing'>('ourtube_discord_activity_type', 'listening'),
  discordOnlineStatus: getStored<'online' | 'idle' | 'dnd' | 'invisible'>('ourtube_discord_online_status', 'online'),
  discordActivityName: getStored<string>('ourtube_discord_activity_name', 'OurTube'),
  discordUseDetails: getStored<boolean>('ourtube_discord_use_details', false),
  discordButton1Visible: getStored<boolean>('ourtube_discord_btn1_vis', true),
  discordButton1Text: getStored<string>('ourtube_discord_btn1_text', 'Listen on YouTube Music'),
  discordButton2Visible: getStored<boolean>('ourtube_discord_btn2_vis', true),
  discordButton2Text: getStored<string>('ourtube_discord_btn2_text', 'Visit OurTube'),

  // Content Defaults
  homeLayoutMode: getStored<HomeLayoutMode>('koda_home_layout', 'spotlight'),
  filterExplicit: getStored<boolean>('koda_filter_explicit', false),
  incognitoSession: false,

  // Appearance Actions
  setThemeMode: (mode: ThemeMode) => {
    setStored('koda_theme_mode', mode);
    set({ themeMode: mode });
    applyTheme(get().themeBundle, mode);
  },

  updateThemeBundle: (patch: Partial<ThemeBundle>) => {
    const next: ThemeBundle = { ...get().themeBundle, ...patch, presetId: 'custom', name: 'Custom' };
    storeBundle(next);
    if (patch.scheme) localStorage.setItem('koda_palette_style', patch.scheme);
    set({ themeBundle: next, paletteStyle: next.scheme });
    applyTheme(next, get().themeMode);
  },

  applyThemePreset: (presetId: string) => {
    const preset = presetById(presetId) ?? THEME_PRESETS[0];
    const next = bundleFromPreset(preset);
    storeBundle(next);
    localStorage.setItem('koda_palette_style', next.scheme);
    set({ themeBundle: next, paletteStyle: next.scheme });
    if (preset.mode && preset.mode !== get().themeMode) {
      get().setThemeMode(preset.mode);
    } else {
      applyTheme(next, get().themeMode);
    }
  },

  setThemeBundle: (bundle: ThemeBundle) => {
    storeBundle(bundle);
    localStorage.setItem('koda_palette_style', bundle.scheme);
    set({ themeBundle: bundle, paletteStyle: bundle.scheme });
    applyTheme(bundle, get().themeMode);
  },

  setSelectedPaletteId: (paletteId: string) => {
    localStorage.setItem('koda_selected_palette', paletteId);
    set({ selectedPaletteId: paletteId });
    const pal = APP_PALETTES.find((p) => p.id === paletteId) || APP_PALETTES[0];
    // A palette is the theme's seed colour: used as-is with the "seed" source,
    // and while nothing is playing with the artwork source.
    get().updateThemeBundle({ seed: pal.seedPrimary.toUpperCase() });
  },

  setPaletteStyle: (style: PaletteStyle) => {
    get().updateThemeBundle({ scheme: style });
  },

  setPlayerStyle: (style: PlayerStyle) => {
    localStorage.setItem('koda_player_style', style);
    set({ playerStyle: style });
    usePlayerStore.getState().setPlayerStyle(style);
  },

  setAmbientBackground: (enabled: boolean) => {
    localStorage.setItem('koda_ambient_bg', String(enabled));
    set({ ambientBackground: enabled });
    usePlayerStore.getState().setAmbientBackground(enabled);
  },

  setAmbientIntensity: (intensity: number) => {
    setStored('koda_ambient_intensity', intensity);
    set({ ambientIntensity: intensity });
  },

  setReduceMotion: (reduce: boolean) => {
    setStored('koda_reduce_motion', reduce);
    set({ reduceMotion: reduce });
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-reduce-motion', String(reduce));
    }
  },

  setBottomEqualizer: (enabled: boolean) => {
    localStorage.setItem('koda_bottom_equalizer', String(enabled));
    set({ bottomEqualizer: enabled });
  },

  // Playback Actions
  setAudioQuality: (quality: AudioStreamQuality) => {
    setStored('koda_audio_quality', quality);
    set({ audioQuality: quality });
  },

  setVideoQuality: (quality: 'auto' | '1080p' | '720p' | '480p') => {
    setStored('koda_video_quality', quality);
    set({ videoQuality: quality });
    usePlayerStore.getState().setVideoQuality(quality);
  },

  setCrossfadeEnabled: (enabled: boolean) => {
    setStored('koda_crossfade_enabled', enabled);
    set({ crossfadeEnabled: enabled });
  },

  setCrossfadeDuration: (seconds: number) => {
    setStored('koda_crossfade_duration', seconds);
    set({ crossfadeDuration: seconds });
  },

  setAutoLoadQueue: (enabled: boolean) => {
    setStored('koda_auto_load_queue', enabled);
    set({ autoLoadQueue: enabled });
    if (usePlayerStore.getState().autoplay !== enabled) {
      usePlayerStore.getState().toggleAutoplay();
    }
  },

  setSaveListeningHistory: (enabled: boolean) => {
    setStored('koda_save_history', enabled);
    set({ saveListeningHistory: enabled });
  },

  setAudioNormalization: (enabled: boolean) => {
    setStored('koda_audio_normalization', enabled);
    set({ audioNormalization: enabled });
  },

  setLosslessEnabled: (enabled: boolean) => {
    clearLosslessCache();
    setStored('ourtube_lossless_enabled', enabled);
    set({ losslessEnabled: enabled });
  },

  addLosslessAddon: (addon: LosslessAddonConfig) => {
    clearLosslessCache();
    const list = get().losslessAddons.filter((a) => a.id !== addon.id);
    const updated = [...list, addon];
    setStored('ourtube_lossless_addons', updated);
    set({ losslessAddons: updated });
  },

  removeLosslessAddon: (id: string) => {
    clearLosslessCache();
    const updated = get().losslessAddons.filter((a) => a.id !== id);
    setStored('ourtube_lossless_addons', updated);
    set({ losslessAddons: updated });
  },

  toggleLosslessAddon: (id: string) => {
    clearLosslessCache();
    const updated = get().losslessAddons.map((a) => (a.id === id ? { ...a, enabled: !a.enabled } : a));
    setStored('ourtube_lossless_addons', updated);
    set({ losslessAddons: updated });
  },

  setDacBitPerfectExclusive: (enabled: boolean) => {
    setStored('ourtube_dac_exclusive', enabled);
    set({ dacBitPerfectExclusive: enabled });
  },
  setCloseToTray: (enabled: boolean) => {
    setStored('ourtube_close_to_tray', enabled);
    set({ closeToTray: enabled });
  },
  setCustomTitleBar: (enabled: boolean) => {
    setStored('ourtube_custom_title_bar', enabled);
    set({ customTitleBar: enabled });
  },
  setStartInTray: (enabled: boolean) => {
    setStored('ourtube_start_in_tray', enabled);
    set({ startInTray: enabled });
  },
  setHotkeysEnabled: (enabled: boolean) => {
    setStored('ourtube_hotkeys_enabled', enabled);
    set({ hotkeysEnabled: enabled });
  },
  setHotkey: (action: string, keys: string | null) => {
    const next = { ...get().hotkeys };
    if (keys === null) delete next[action];
    else next[action] = keys;
    setStored('ourtube_hotkeys', next);
    set({ hotkeys: next });
  },

  setOutputDevice: (deviceId: string | null) => {
    setStored('ourtube_output_device', deviceId);
    set({ outputDeviceId: deviceId });
  },

  setDeviceMode: (deviceId: string | null, mode: 'exclusive' | 'shared') => {
    const next = { ...get().deviceModes, [deviceKey(deviceId)]: mode };
    setStored('ourtube_device_modes', next);
    set({ deviceModes: next });
  },

  setEqProfile: (profile: EqProfile) => {
    const next = { ...get().eqProfiles, [deviceKey(get().outputDeviceId)]: sanitizeProfile(profile) };
    setStored('ourtube_eq_profiles', next);
    set({ eqProfiles: next });
  },

  setGapless: (enabled: boolean) => {
    setStored('ourtube_gapless', enabled);
    set({ gapless: enabled });
  },

  // Discord Actions
  setDiscordRpcEnabled: (enabled: boolean) => {
    setStored('koda_discord_rpc_enabled', enabled);
    set({ discordRpcEnabled: enabled, discordStatus: enabled ? 'idle' : 'disconnected' });
  },

  setDiscordShowElapsed: (show: boolean) => {
    setStored('koda_discord_show_elapsed', show);
    set({ discordShowElapsed: show });
  },

  setDiscordShowArtwork: (show: boolean) => {
    setStored('koda_discord_show_artwork', show);
    set({ discordShowArtwork: show });
  },

  setDiscordShowButtons: (show: boolean) => {
    setStored('koda_discord_show_buttons', show);
    set({ discordShowButtons: show });
  },

  setDiscordIncognito: (incognito: boolean) => {
    setStored('koda_discord_incognito', incognito);
    set({ discordIncognito: incognito });
  },

  setDiscordStatus: (status: DiscordStatus) => {
    set({ discordStatus: status });
  },

  setDiscordUser: (user: DiscordUser | null) => {
    set({ discordUser: user });
  },

  setDiscordConnected: (connected: boolean) => {
    set({ discordConnected: connected });
  },

  setDiscordGateway: (gateway: 'off' | 'connecting' | 'ready' | 'error', problem: string | null = null) => {
    set({ discordGateway: gateway, discordProblem: problem });
  },

  setDiscordActivityType: (type: 'listening' | 'playing' | 'watching' | 'competing') => {
    setStored('ourtube_discord_activity_type', type);
    set({ discordActivityType: type });
  },

  setDiscordOnlineStatus: (status: 'online' | 'idle' | 'dnd' | 'invisible') => {
    setStored('ourtube_discord_online_status', status);
    set({ discordOnlineStatus: status });
  },

  setDiscordActivityName: (name: string) => {
    setStored('ourtube_discord_activity_name', name);
    set({ discordActivityName: name });
  },

  setDiscordUseDetails: (useDetails: boolean) => {
    setStored('ourtube_discord_use_details', useDetails);
    set({ discordUseDetails: useDetails });
  },

  setDiscordButton1Visible: (visible: boolean) => {
    setStored('ourtube_discord_btn1_vis', visible);
    set({ discordButton1Visible: visible });
  },

  setDiscordButton1Text: (text: string) => {
    setStored('ourtube_discord_btn1_text', text);
    set({ discordButton1Text: text });
  },

  setDiscordButton2Visible: (visible: boolean) => {
    setStored('ourtube_discord_btn2_vis', visible);
    set({ discordButton2Visible: visible });
  },

  setDiscordButton2Text: (text: string) => {
    setStored('ourtube_discord_btn2_text', text);
    set({ discordButton2Text: text });
  },

  // Content Actions
  setHomeLayoutMode: (mode: HomeLayoutMode) => {
    setStored('koda_home_layout', mode);
    set({ homeLayoutMode: mode });
  },

  setFilterExplicit: (filter: boolean) => {
    setStored('koda_filter_explicit', filter);
    set({ filterExplicit: filter });
  },

  setIncognitoSession: (incognito: boolean) => {
    if (typeof window !== 'undefined') {
      (window as any).__koda_incognito_session = incognito;
    }
    set({ incognitoSession: incognito });
  },

  getStorageEstimate: async (): Promise<{ usedMb: string; quotaMb: string }> => {
    if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.estimate) {
      try {
        const est = await navigator.storage.estimate();
        const used = ((est.usage || 0) / (1024 * 1024)).toFixed(1);
        const quota = ((est.quota || 0) / (1024 * 1024)).toFixed(0);
        return { usedMb: `${used} MB`, quotaMb: `${quota} MB` };
      } catch {
        // fallback
      }
    }
    return { usedMb: '1.2 MB', quotaMb: 'Available' };
  },

  clearLocalCache: async (): Promise<boolean> => {
    try {
      if (typeof window !== 'undefined' && 'caches' in window) {
        const keys = await window.caches.keys();
        await Promise.all(keys.map((k) => window.caches.delete(k)));
      }
      return true;
    } catch (err) {
      console.warn('[SettingsStore] Clear cache error:', err);
      return false;
    }
  },

  exportUserData: () => {
    try {
      const tasteState = useTasteStore.getState();
      const payload = {
        version: 2,
        exportedAt: new Date().toISOString(),
        taste: {
          likedTracks: tasteState.likedTracks,
          history: tasteState.history,
          savedPlaylists: tasteState.savedPlaylists,
          followedArtists: tasteState.followedArtists,
          subscribedChannels: tasteState.subscribedChannels,
          likedVideos: tasteState.likedVideos,
          pickedArtists: tasteState.pickedArtists,
          pickedGenres: tasteState.pickedGenres,
          deckVerdicts: tasteState.deckVerdicts
        },
        settings: {
          themeMode: get().themeMode,
          themeBundle: get().themeBundle,
          selectedPaletteId: get().selectedPaletteId,
          paletteStyle: get().paletteStyle,
          playerStyle: get().playerStyle,
          audioQuality: get().audioQuality,
          videoQuality: get().videoQuality,
          crossfadeEnabled: get().crossfadeEnabled,
          crossfadeDuration: get().crossfadeDuration,
          autoLoadQueue: get().autoLoadQueue,
          saveListeningHistory: get().saveListeningHistory,
          audioNormalization: get().audioNormalization,
          homeLayoutMode: get().homeLayoutMode,
          filterExplicit: get().filterExplicit
        }
      };

      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ourtube-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.warn('[SettingsStore] Export data failed:', err);
    }
  },

  importUserData: async (file: File): Promise<boolean> => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (parsed.taste) {
        await useTasteStore.getState().importTasteData(parsed.taste);
      } else if (Array.isArray(parsed.liked)) {
        await useTasteStore.getState().importTasteData({ likedTracks: parsed.liked });
      }
      if (parsed.settings && typeof parsed.settings === 'object') {
        const s = parsed.settings;
        if (s.themeMode) get().setThemeMode(s.themeMode);
        if (s.selectedPaletteId) get().setSelectedPaletteId(s.selectedPaletteId);
        if (s.paletteStyle) get().setPaletteStyle(s.paletteStyle);
        if (s.themeBundle && typeof s.themeBundle === 'object') {
          get().setThemeBundle(sanitizeBundle(s.themeBundle, get().themeBundle));
        }
        if (s.playerStyle) get().setPlayerStyle(s.playerStyle);
        if (s.audioQuality) get().setAudioQuality(s.audioQuality);
        if (s.videoQuality) get().setVideoQuality(s.videoQuality);
        if (typeof s.crossfadeEnabled === 'boolean') get().setCrossfadeEnabled(s.crossfadeEnabled);
        if (typeof s.crossfadeDuration === 'number') get().setCrossfadeDuration(s.crossfadeDuration);
        if (typeof s.autoLoadQueue === 'boolean') get().setAutoLoadQueue(s.autoLoadQueue);
        if (typeof s.saveListeningHistory === 'boolean') get().setSaveListeningHistory(s.saveListeningHistory);
        if (typeof s.audioNormalization === 'boolean') get().setAudioNormalization(s.audioNormalization);
        if (s.homeLayoutMode) get().setHomeLayoutMode(s.homeLayoutMode);
        if (typeof s.filterExplicit === 'boolean') get().setFilterExplicit(s.filterExplicit);
      }
      return true;
    } catch (err) {
      console.warn('[SettingsStore] Import data failed:', err);
      return false;
    }
  },

  resetToDefaults: () => {
    if (typeof localStorage !== 'undefined') {
      const keys = [
        'koda_theme_mode',
        'koda_selected_palette',
        'koda_palette_style',
        'ourtube_theme_bundle_v1',
        'koda_player_style',
        'koda_ambient_bg',
        'koda_ambient_intensity',
        'koda_reduce_motion',
        'koda_audio_quality',
        'koda_video_quality',
        'koda_crossfade_enabled',
        'koda_crossfade_duration',
        'koda_auto_load_queue',
        'koda_save_history',
        'koda_audio_normalization',
        'koda_discord_rpc_enabled',
        'koda_discord_show_elapsed',
        'koda_discord_show_artwork',
        'koda_discord_show_buttons',
        'koda_discord_incognito',
        'koda_home_layout',
        'koda_filter_explicit'
      ];
      keys.forEach((k) => localStorage.removeItem(k));
    }
    // Re-apply default theme
    applyTheme(bundleFromPreset(THEME_PRESETS[0]), 'dark');
    window.location.reload();
  }
}));

// Apply the saved theme at startup (before, the app kept the built-in dark
// colours until a song played, and a saved light or AMOLED mode wasn't applied).
if (typeof document !== 'undefined') {
  const { themeBundle, themeMode } = useSettingsStore.getState();
  applyTheme(themeBundle, themeMode);
}

/** The equalizer for the device currently in use. */
export function currentEqProfile(state = useSettingsStore.getState()): EqProfile {
  return state.eqProfiles[deviceKey(state.outputDeviceId)] ?? FLAT_PROFILE;
}

/** Exclusive (bit-perfect) or shared mode for the device currently in use. */
export function currentDeviceMode(state = useSettingsStore.getState()): 'exclusive' | 'shared' {
  return state.deviceModes[deviceKey(state.outputDeviceId)] ?? 'exclusive';
}
