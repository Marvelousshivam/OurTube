import { create } from 'zustand';
import {
  TrackMetadata,
  PlaybackMode,
  VideoQuality,
  RepeatMode,
  PlayerStyle,
  LyricsData,
  QueueEntry,
  VideoItem,
  YouTubeAudioTrackOption,
  YouTubeCaptionTrackOption
} from '../types';
import { applyDynamicThemeFromImage } from '../theme/dynamicTheme';
import { useTasteStore } from './tasteStore';
import { useSettingsStore } from './settingsStore';
import { resolveLosslessForTrack, type ResolvedLosslessStream } from '../api/losslessAddon';
import {
  resolveStream,
  prefetchStream,
  prefetchVideoStream,
  getCachedStream,
  invalidateStreamCache,
  toDesktopStreamUrl
} from '../api/streamResolver';
import { sizedArtwork } from '../api/artworkService';
import {
  asEntry,
  buildContextQueue,
  buildOneOffQueue,
  addToUserQueue,
  clearUpcomingUserQueue,
  extendStation,
  computeJump,
  shuffleUpcomingQueue,
  moveUpcomingEntry,
  playEntryNext,
  clearUpcoming
} from '../playback/queueTimeline';
import { rememberDuration } from '../playback/durations';
import { lyricsMemoryFor, rememberLyrics } from '../lyrics/memory';
import { innertubeService } from '../api/innertubeService';
import { lyricsService } from '../api/lyricsService';
import type { LyricsSourceId } from '../lyrics/sources';
import type { SourceState } from '../lyrics/repository';
import { pushWatchEntry } from '../navigation/router';
import { isLocalTrack, isLosslessCodec, localSong, localStreamUrl } from '../library/localLibrary';

// Monotonic request counter for bulletproof track activation and race-condition prevention
let activePlaybackToken = 0;
let isFetchingRadio = false;
let sleepTimerHandle: any = null;
let sleepFadeInProgress = false;
/** `sleepTimerMinutes` value meaning "stop when the current track ends". */
export const SLEEP_END_OF_TRACK = -1;
const SLEEP_FADE_MS = 8000;
let seekNonceCounter = 0;
/** Recovery attempts for the current track's stream (P1 in the audit). */
let streamRecovery: { trackId: string; attempts: number; inFlight: boolean } = {
  trackId: '',
  attempts: 0,
  inFlight: false
};
const MAX_STREAM_RECOVERIES = 2;
/** Songs skipped one after another because they wouldn't play. */
let skippedInARow = 0;
const MAX_SKIPS_IN_A_ROW = 4;

export const ACTIVE_VIDEO_STORAGE_KEY = 'koda_last_active_video';

export function saveActiveVideoSnapshot(video: VideoItem | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!video) {
      localStorage.removeItem(ACTIVE_VIDEO_STORAGE_KEY);
    } else {
      localStorage.setItem(ACTIVE_VIDEO_STORAGE_KEY, JSON.stringify(video));
    }
  } catch {}
}

export function loadActiveVideoSnapshot(videoId?: string): VideoItem | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(ACTIVE_VIDEO_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as VideoItem;
    if (!parsed || typeof parsed.id !== 'string') return null;
    if (videoId && parsed.id !== videoId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function syncVideoWatchUrl(videoId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const currentHash = window.location.hash;
    if (videoId) {
      if (currentHash !== `#watch?v=${encodeURIComponent(videoId)}`) pushWatchEntry(videoId);
    } else if (currentHash.startsWith('#watch')) {
      pushWatchEntry(null);
    }
  } catch {}
}

export interface StreamSpec {
  isLossless: boolean;
  badgeText: string;
  shortBadgeText: string;
  codec: string;
  sampleRate?: number;
  bitDepth?: number;
  bitrateKbps?: number;
  sourceName: string;
  outputMode: 'WASAPI Exclusive (Bit-Perfect)' | 'WASAPI Shared' | 'Standard Shared Mixer';
  dacDeviceName?: string;
}

interface PlayerState {
  currentTrack: TrackMetadata | null;
  isPlaying: boolean;
  playbackMode: PlaybackMode;
  currentTime: number;
  lastProgressAt: number;
  bufferedTime: number;
  seekTarget: { time: number; nonce: number } | null;
  duration: number;
  volume: number;
  isMuted: boolean;
  isBuffering: boolean;
  repeatMode: RepeatMode;
  isShuffled: boolean;
  stationMood: string;
  unshuffledQueue: QueueEntry[] | null;
  queue: QueueEntry[];
  queueIndex: number;
  videoQuality: VideoQuality;
  streamAudioUrl: string | null;
  streamVideoUrl: string | null;
  activeStreamSpec: StreamSpec | null;
  fallbackAudioUrl: string | null;
  dacFailedForTrack: boolean;
  setActiveStreamSpec: (spec: StreamSpec | null) => void;
  /**
   * Leaves the current output path after a failure.
   * - `{ from: 'dac' }`: the native bit-perfect engine failed. The same lossless
   *   stream keeps playing through the normal <audio> element (Windows mixer).
   * - default (`'html'`): the <audio> element could not play the lossless
   *   stream, so it switches to the YouTube AAC fallback.
   */
  downgradeDacToStandardFallback: (opts?: { from?: 'dac' | 'html'; reason?: string }) => void;
  /** Re-resolves the current track after a stream error or long stall and
   * resumes at the same position; after 2 failed tries it skips the track. */
  recoverFromStreamError: (reason: string) => Promise<void>;
  /** Called once audio is actually playing, so later errors get fresh retries. */
  markStreamHealthy: () => void;
  /** Short message for the playback toast (null = hidden). */
  playbackNotice: string | null;
  setPlaybackNotice: (notice: string | null) => void;
  isExpanded: boolean;
  isLyricsOpen: boolean;
  isQueueOpen: boolean;
  playerStyle: PlayerStyle;
  ambientBackground: boolean;
  autoplay: boolean;
  lyricsData: LyricsData | null;
  isLyricsLoading: boolean;
  lyricsSourceStates: Partial<Record<LyricsSourceId, SourceState>>;
  selectedLyricsSource: LyricsSourceId | null;
  lyricsTimingOffsetMs: number;
  setSelectedLyricsSource: (source: LyricsSourceId | null) => Promise<void>;
  setLyricsTimingOffsetMs: (offsetMs: number) => void;
  reloadCurrentLyrics: () => Promise<void>;

  // Video Mode State & Actions (Matching Koda VideoPlayerContent)
  currentVideo: VideoItem | null;
  isVideoWatchOpen: boolean;
  isMiniVideoPlayerOpen: boolean;
  videoPlaybackError: string | null;
  activeChannel: { id?: string; name: string; avatarUrl?: string } | null;
  openChannel: (channel: { id?: string; name: string; avatarUrl?: string }) => void;
  closeChannel: () => void;
  playVideo: (video: VideoItem) => Promise<void>;
  hydrateCurrentVideo: (partial: Partial<VideoItem>) => void;
  setVideoWatchOpen: (open: boolean) => void;
  setMiniVideoPlayerOpen: (open: boolean) => void;
  setVideoPlaybackError: (err: string | null) => void;
  minimizeVideo: () => void;
  closeVideo: () => void;
  listenAsMusic: () => Promise<void>;
  retryVideoStream: (fallbackQuality?: VideoQuality) => Promise<boolean>;

  // Playback Control & Koda Features
  playbackSpeed: number;
  isHoldTo2x: boolean;
  audioTracks: YouTubeAudioTrackOption[];
  selectedAudioTrackId: string | null;
  captionTracks: YouTubeCaptionTrackOption[];
  selectedCaptionTrackId: string | null;
  resumedFromSeconds: number | null;
  isLooping: boolean;
  fitMode: 'fit' | 'fill';
  sleepTimerEndsAt: number | null;
  sleepTimerMinutes: number | null;
  setPlaybackSpeed: (speed: number) => void;
  setHoldTo2x: (active: boolean) => void;
  setAudioTrack: (trackId: string) => Promise<void>;
  setCaptionTrack: (trackId: string | null) => void;
  clearResumedFrom: () => void;
  preloadRelatedVideoStreams: (videoIds: string[]) => void;
  toggleLoop: () => void;
  toggleFitMode: () => void;
  /** Minutes, `SLEEP_END_OF_TRACK` to stop when the current track ends, or null to cancel. */
  setSleepTimer: (minutes: number | null) => void;
  /** Fades the volume out over a few seconds, pauses, then restores the volume. */
  fadeOutAndPause: () => Promise<void>;

  // Actions
  playTrack: (track: TrackMetadata, newQueue?: TrackMetadata[], sourceTitle?: string) => Promise<void>;
  jumpToQueueIndex: (index: number) => Promise<void>;
  _streamAndActivateTrack: (track: TrackMetadata) => Promise<void>;
  togglePlay: () => void;
  seek: (time: number) => void;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  toggleAutoplay: () => void;
  nextTrack: () => Promise<void>;
  prevTrack: () => Promise<void>;
  setPlaybackMode: (mode: PlaybackMode) => void;
  setVideoQuality: (quality: VideoQuality) => void;
  toggleRepeat: () => void;
  toggleShuffle: () => void;
  setExpanded: (expanded: boolean) => void;
  setLyricsOpen: (open: boolean) => void;
  setQueueOpen: (open: boolean) => void;
  setPlayerStyle: (style: PlayerStyle) => void;
  setAmbientBackground: (enabled: boolean) => void;
  addToQueue: (track: TrackMetadata, playNext?: boolean) => void;
  removeFromQueue: (index: number) => void;
  clearUserQueue: () => void;
  /** Drag to reorder: moves an upcoming entry (indexes into `queue`). */
  moveQueueEntry: (from: number, to: number) => void;
  /** Moves an upcoming entry to play right after the current song. */
  playQueueEntryNext: (index: number) => void;
  /** Shuffles what's coming up once (unlike the shuffle mode toggle). */
  shuffleUpcoming: () => void;
  /** Clears everything after the current song except autoplay. */
  clearUpcomingQueue: () => void;
  /** Puts back the queue as it was before the last remove or clear. */
  undoQueueChange: () => void;
  queueUndo: { queue: QueueEntry[]; queueIndex: number; label: string } | null;
  updatePlaybackProgress: (currentTime: number, duration: number, bufferedTime?: number) => void;
  setBuffering: (isBuffering: boolean) => void;
  loadRadioQueue: (trackId: string, mood?: string) => Promise<void>;
  loadLyricsForTrack: (track: TrackMetadata, reqToken?: number) => Promise<void>;
  preloadUpcomingTracks: (tracks: TrackMetadata[]) => Promise<void>;
}

/** A stream ready to play: the store's fields for it. */
export interface PlayableStream {
  streamAudioUrl: string;
  fallbackAudioUrl: string | null;
  streamVideoUrl: string | null;
  spec: StreamSpec;
}

/**
 * Resolves what a track will play: a lossless addon stream when one is
 * enabled and has the song (with the YouTube stream as its fallback), else
 * the YouTube stream. Shared by normal playback and the gapless preparation.
 */
/** A song from the user's own folders: its own file, no network. */
async function resolveLocalStream(id: string, playbackSpeed: number): Promise<PlayableStream | null> {
  const url = await localStreamUrl(id);
  const song = localSong(id);
  if (!url || !song) return null;
  const isLossless = isLosslessCodec(song.codec);
  const isDacBitPerfect = isLossless && useSettingsStore.getState().dacBitPerfectExclusive && playbackSpeed === 1;
  const kbps = song.bitrate ?? undefined;
  const depth = song.bitDepth ?? 16;
  const khz = ((song.sampleRate ?? 44100) / 1000).toFixed((song.sampleRate ?? 44100) % 1000 === 0 ? 0 : 1);
  const short = isLossless ? `${depth}-BIT ${song.codec}` : `${kbps ? `${kbps}k ` : ''}${song.codec}`;
  return {
    streamAudioUrl: url,
    fallbackAudioUrl: null,
    streamVideoUrl: null,
    spec: {
      isLossless,
      badgeText: isLossless ? `${depth}-BIT / ${khz}KHZ ${song.codec} • ${isDacBitPerfect ? 'BIT-PERFECT' : 'YOUR FILE'}` : `${short} • YOUR FILE`,
      shortBadgeText: isDacBitPerfect ? `${short} • BIT-PERFECT` : short,
      codec: song.codec,
      sampleRate: song.sampleRate ?? undefined,
      bitDepth: song.bitDepth ?? undefined,
      bitrateKbps: kbps,
      sourceName: 'Your files',
      outputMode: isDacBitPerfect ? 'WASAPI Exclusive (Bit-Perfect)' : 'Standard Shared Mixer'
    }
  };
}

/** YouTube Music's radio for a song. For one of the user's files, the same song there seeds it. */
async function radioFor(track: Pick<TrackMetadata, 'id' | 'title' | 'artist'>): Promise<TrackMetadata[]> {
  if (!isLocalTrack(track.id)) return innertubeService.getWatchNextRadio(track.id);
  const found = await innertubeService.search(`${track.title} ${track.artist}`, 'songs');
  const same = found.find((t) => /^[\w-]{11}$/.test(t.id));
  return same ? innertubeService.getWatchNextRadio(same.id) : [];
}

export async function resolvePlayableStream(
  track: TrackMetadata,
  mode: PlaybackMode,
  videoQuality: VideoQuality,
  playbackSpeed: number,
  superseded: () => boolean = () => false
): Promise<PlayableStream | null> {
  if (isLocalTrack(track.id)) return resolveLocalStream(track.id, playbackSpeed);
  const settings = useSettingsStore.getState();
  const hasEnabledAddons = settings.losslessEnabled && settings.losslessAddons.some((a) => a.enabled);

  const ytPromise = resolveStream({ videoId: track.id, quality: videoQuality, mode });
  const losslessPromise =
    hasEnabledAddons && mode === 'music'
      ? resolveLosslessForTrack(track, settings.losslessAddons, settings.rzZombieTracker)
      : Promise.resolve(null);
  const [res, losslessRes] = await Promise.all([ytPromise, losslessPromise]);
  if (superseded()) return null;

  if (losslessRes?.url) {
    const isDacBitPerfect =
      settings.dacBitPerfectExclusive &&
      playbackSpeed === 1 &&
      typeof window !== 'undefined' &&
      Boolean((window as any).__TAURI_INTERNALS__);
    const sampleRate = losslessRes.sampleRate || 44100;
    const bitDepth = losslessRes.bitDepth || 16;
    const codec = losslessRes.codec || 'FLAC';
    const rateKhz = (sampleRate / 1000).toFixed(sampleRate % 1000 === 0 ? 0 : 1);
    const badgeText = isDacBitPerfect
      ? `${bitDepth}-BIT / ${rateKhz}KHZ ${codec} • BIT-PERFECT`
      : `${bitDepth}-BIT / ${rateKhz}KHZ ${codec} • ${bitDepth >= 24 ? 'HI-RES' : 'LOSSLESS'}`;
    const shortBadgeText = isDacBitPerfect ? `${bitDepth}-BIT ${codec} • BIT-PERFECT` : `${bitDepth}-BIT ${codec}`;
    // Desktop: play through the local stream server (one CORS origin for
    // the visualizers' analyser); the DAC engine unwraps it again.
    const playUrl = await toDesktopStreamUrl(losslessRes.url).catch(() => losslessRes.url);
    return {
      streamAudioUrl: playUrl,
      fallbackAudioUrl: res?.audioUrl || null,
      streamVideoUrl: null,
      spec: {
        isLossless: true,
        badgeText,
        shortBadgeText,
        codec,
        sampleRate,
        bitDepth,
        bitrateKbps: losslessRes.bitrateKbps,
        sourceName: losslessRes.addonName,
        outputMode: isDacBitPerfect ? 'WASAPI Exclusive (Bit-Perfect)' : 'Standard Shared Mixer'
      }
    };
  }
  if (res?.audioUrl) {
    return {
      streamAudioUrl: res.audioUrl,
      fallbackAudioUrl: null,
      streamVideoUrl: res.videoUrl || null,
      spec: {
        isLossless: false,
        badgeText: '256k AAC • STUDIO',
        shortBadgeText: '256k AAC',
        codec: 'AAC',
        bitrateKbps: 256,
        sourceName: 'YouTube Music',
        outputMode: 'Standard Shared Mixer'
      }
    };
  }
  return null;
}

/** The prepared stream for a gapless join, consumed by the next track start. */
let pendingGapless: (PlayableStream & { trackId: string }) | null = null;

/** The native engine has carried on into this track: start it in the app without touching the stream. */
export function setGaplessHandoff(handoff: (PlayableStream & { trackId: string }) | null): void {
  pendingGapless = handoff;
}

/** The track that will play after the current one, or null (end of the queue, repeat one). */
export function peekNextTrack(): TrackMetadata | null {
  const s = usePlayerStore.getState();
  if (s.repeatMode === 'one') return null;
  const next = s.queue[s.queueIndex + 1];
  if (next) return next.track;
  if (s.repeatMode === 'all' && s.queue.length > 1) {
    const first = s.queue.find((e) => e.tier === 'context' || e.tier === 'user') ?? s.queue[0];
    return first.track;
  }
  return null;
}

export const usePlayerStore = create<PlayerState>((set, get) => ({
  currentTrack: null,
  isPlaying: false,
  playbackMode: 'music',
  currentTime: 0,
  lastProgressAt: typeof performance !== 'undefined' ? performance.now() : 0,
  bufferedTime: 0,
  seekTarget: null,
  duration: 0,
  volume: 0.8,
  isMuted: false,
  isBuffering: false,
  repeatMode: 'off',
  isShuffled: false,
  stationMood: 'All',
  unshuffledQueue: null,
  queue: [],
  queueIndex: -1,
  videoQuality: (localStorage.getItem('koda_video_quality')?.replace(/"/g, '') as VideoQuality) || 'auto',
  streamAudioUrl: null,
  streamVideoUrl: null,
  activeStreamSpec: null,
  fallbackAudioUrl: null,
  dacFailedForTrack: false,
  setActiveStreamSpec: (spec) => set({ activeStreamSpec: spec }),
  downgradeDacToStandardFallback: (opts) => {
    const state = get();
    const fallback = state.fallbackAudioUrl;
    const from = opts?.from ?? 'html';

    // The bit-perfect engine failed but the lossless stream itself may be fine:
    // keep it, just play it through the standard element instead.
    if (from === 'dac' && state.activeStreamSpec?.isLossless && !state.dacFailedForTrack) {
      const sr = state.activeStreamSpec.sampleRate || 44100;
      const bd = state.activeStreamSpec.bitDepth || 16;
      const codec = state.activeStreamSpec.codec || 'FLAC';
      const rateKhz = (sr / 1000).toFixed(sr % 1000 === 0 ? 0 : 1);
      set({
        dacFailedForTrack: true,
        playbackNotice: `Bit-perfect output stopped${opts?.reason ? ` (${opts.reason})` : ''}. Still playing lossless through Windows audio.`,
        activeStreamSpec: {
          ...state.activeStreamSpec,
          outputMode: 'Standard Shared Mixer',
          dacDeviceName: undefined,
          badgeText: `${bd}-BIT / ${rateKhz}KHZ ${codec} • ${bd >= 24 ? 'HI-RES' : 'LOSSLESS'}`,
          shortBadgeText: `${bd}-BIT ${codec}`
        }
      });
      return;
    }

    // A normal song sent to the picked output device: play it through Windows instead.
    if (from === 'dac' && state.activeStreamSpec && !state.activeStreamSpec.isLossless) {
      set({
        dacFailedForTrack: true,
        playbackNotice: `Couldn't play this song on the chosen output device${opts?.reason ? ` (${opts.reason})` : ''}, so it's playing on the Windows default.`,
        activeStreamSpec: { ...state.activeStreamSpec, outputMode: 'Standard Shared Mixer', dacDeviceName: undefined, badgeText: '256k AAC • STUDIO' }
      });
      return;
    }

    if (fallback) {
      set({
        streamAudioUrl: fallback,
        fallbackAudioUrl: null,
        dacFailedForTrack: true,
        playbackNotice: `Lossless stream couldn't play${opts?.reason ? ` (${opts.reason})` : ''}, switched to YouTube 256k AAC.`,
        activeStreamSpec: {
          isLossless: false,
          badgeText: '256k AAC • STUDIO',
          shortBadgeText: '256k AAC',
          codec: 'AAC',
          bitrateKbps: 256,
          sourceName: 'YouTube Music',
          outputMode: 'Standard Shared Mixer'
        }
      });
    } else if (state.activeStreamSpec) {
      const sr = state.activeStreamSpec.sampleRate || 44100;
      const bd = state.activeStreamSpec.bitDepth || 16;
      const codec = state.activeStreamSpec.codec || 'FLAC';
      const rateKhz = (sr / 1000).toFixed(sr % 1000 === 0 ? 0 : 1);
      set({
        dacFailedForTrack: true,
        activeStreamSpec: {
          ...state.activeStreamSpec,
          outputMode: 'Standard Shared Mixer',
          dacDeviceName: undefined,
          badgeText: `${bd}-BIT / ${rateKhz}KHZ ${codec} • ${bd >= 24 ? 'HI-RES' : 'LOSSLESS'}`,
          shortBadgeText: `${bd}-BIT ${codec}`
        }
      });
    } else {
      set({ dacFailedForTrack: true });
    }
  },
  recoverFromStreamError: async (reason: string) => {
    const { currentTrack, playbackMode } = get();
    if (!currentTrack || playbackMode !== 'music') return;
    if (streamRecovery.trackId !== currentTrack.id) {
      streamRecovery = { trackId: currentTrack.id, attempts: 0, inFlight: false };
    }
    if (streamRecovery.inFlight) return;

    streamRecovery.attempts += 1;
    // One of the user's own files either opens or it doesn't: no retries.
    const isFile = isLocalTrack(currentTrack.id);
    if (isFile || streamRecovery.attempts > MAX_STREAM_RECOVERIES) {
      skippedInARow += 1;
      if (skippedInARow >= MAX_SKIPS_IN_A_ROW) {
        // Offline, or a drive was unplugged: don't run through the whole queue.
        skippedInARow = 0;
        set({
          isPlaying: false,
          isBuffering: false,
          playbackNotice: isFile
            ? 'Stopped: these files can’t be opened. Check that their drive is connected.'
            : 'Stopped: several songs in a row couldn’t be played. Check your connection.'
        });
        return;
      }
      console.warn(`[OurTube Player] Giving up on "${currentTrack.title}" after ${reason}; skipping.`);
      set({
        isBuffering: false,
        playbackNotice: `Couldn't play "${currentTrack.title}", skipping to the next track.`
      });
      await get().nextTrack();
      return;
    }

    const token = activePlaybackToken;
    const resumeAt = get().currentTime;
    console.warn(
      `[OurTube Player] Stream ${reason}; re-resolving "${currentTrack.title}" ` +
        `(attempt ${streamRecovery.attempts}/${MAX_STREAM_RECOVERIES}) at ${resumeAt.toFixed(1)}s`
    );
    streamRecovery.inFlight = true;
    set({ isBuffering: true });
    // The cached URL is the one that just failed (expired, refused, cut off).
    invalidateStreamCache(currentTrack.id);
    try {
      const res = await resolveStream({
        videoId: currentTrack.id,
        quality: get().videoQuality,
        mode: 'music'
      });
      if (token !== activePlaybackToken || get().currentTrack?.id !== currentTrack.id) return;
      if (!res?.audioUrl) throw new Error('no stream URL returned');
      const latest = get().currentTime || resumeAt;
      set({
        streamAudioUrl: res.audioUrl,
        fallbackAudioUrl: null,
        isBuffering: true,
        activeStreamSpec: {
          isLossless: false,
          badgeText: '256k AAC • STUDIO',
          shortBadgeText: '256k AAC',
          codec: 'AAC',
          bitrateKbps: 256,
          sourceName: 'YouTube Music',
          outputMode: 'Standard Shared Mixer'
        },
        seekTarget: latest > 0.5 ? { time: latest, nonce: ++seekNonceCounter } : get().seekTarget
      });
    } catch (err) {
      console.warn('[OurTube Player] Stream recovery failed:', err);
      if (token === activePlaybackToken) {
        streamRecovery.inFlight = false;
        await get().recoverFromStreamError('recovery failed');
        return;
      }
    } finally {
      streamRecovery.inFlight = false;
    }
  },
  markStreamHealthy: () => {
    const id = get().currentTrack?.id;
    if (id && streamRecovery.trackId === id) {
      streamRecovery.attempts = 0;
    }
  },
  playbackNotice: null,
  setPlaybackNotice: (notice) => set({ playbackNotice: notice }),
  isExpanded: false,
  isLyricsOpen: false,
  isQueueOpen: false,
  playerStyle: (localStorage.getItem('koda_player_style') as PlayerStyle) || 'EXPRESSIVE',
  ambientBackground: localStorage.getItem('koda_ambient_bg') !== 'false',
  autoplay: localStorage.getItem('koda_auto_load_queue') !== 'false' && localStorage.getItem('ourtube_autoplay') !== 'false',
  lyricsData: null,
  isLyricsLoading: false,
  lyricsSourceStates: {},
  selectedLyricsSource: null,
  lyricsTimingOffsetMs: 0,
  queueUndo: null,
  currentVideo: null,
  isVideoWatchOpen: false,
  isMiniVideoPlayerOpen: false,
  videoPlaybackError: null,
  activeChannel: null,

  openChannel: (channel) => {
    set({ activeChannel: channel });
  },

  closeChannel: () => {
    set({ activeChannel: null });
  },

  playbackSpeed: 1.0,
  isHoldTo2x: false,
  audioTracks: [],
  selectedAudioTrackId: null,
  captionTracks: [],
  selectedCaptionTrackId: null,
  resumedFromSeconds: null,
  isLooping: false,
  fitMode: 'fit',
  sleepTimerEndsAt: null,
  sleepTimerMinutes: null,

  setVideoPlaybackError: (err: string | null) => {
    set({ videoPlaybackError: err });
  },

  setPlaybackSpeed: (speed: number) => {
    set({ playbackSpeed: speed });
  },

  setHoldTo2x: (active: boolean) => {
    set({ isHoldTo2x: active });
  },

  setCaptionTrack: (trackId: string | null) => {
    set({ selectedCaptionTrackId: trackId });
  },

  clearResumedFrom: () => {
    set({ resumedFromSeconds: null });
  },

  preloadRelatedVideoStreams: (videoIds: string[]) => {
    const quality = get().videoQuality;
    const firstId = videoIds.find((id) => Boolean(id));
    if (!firstId) return;
    setTimeout(() => {
      prefetchVideoStream(firstId, quality);
    }, 1500);
  },

  setAudioTrack: async (trackId: string) => {
    const track = get().audioTracks.find((t) => t.id === trackId);
    if (track?.url) {
      set({
        streamAudioUrl: track.url,
        selectedAudioTrackId: trackId
      });
      return;
    }
    const currentVideoId = get().currentVideo?.id || get().currentTrack?.id;
    if (currentVideoId) {
      set({ isBuffering: true });
      try {
        const res = await resolveStream({
          videoId: currentVideoId,
          quality: get().videoQuality,
          mode: 'video',
          audioTrackId: trackId
        });
        if (res.audioUrl) {
          set({
            streamAudioUrl: res.audioUrl,
            selectedAudioTrackId: trackId,
            audioTracks: res.audioTracks || get().audioTracks,
            isBuffering: false
          });
        } else {
          set({ isBuffering: false });
        }
      } catch {
        set({ isBuffering: false });
      }
    }
  },

  toggleLoop: () => {
    set((state) => ({ isLooping: !state.isLooping }));
  },

  toggleFitMode: () => {
    set((state) => ({ fitMode: state.fitMode === 'fit' ? 'fill' : 'fit' }));
  },

  setSleepTimer: (minutes: number | null) => {
    if (sleepTimerHandle) {
      clearTimeout(sleepTimerHandle);
      sleepTimerHandle = null;
    }
    if (minutes === SLEEP_END_OF_TRACK) {
      // Checked by the player when the track ends (AudioMediaElement).
      set({ sleepTimerEndsAt: null, sleepTimerMinutes: SLEEP_END_OF_TRACK });
      return;
    }
    if (minutes === null || minutes <= 0) {
      set({ sleepTimerEndsAt: null, sleepTimerMinutes: null });
      return;
    }
    const endsAt = Date.now() + minutes * 60 * 1000;
    set({ sleepTimerEndsAt: endsAt, sleepTimerMinutes: minutes });
    // Start the fade early so playback stops right at the chosen time.
    const delay = Math.max(0, minutes * 60 * 1000 - SLEEP_FADE_MS);
    sleepTimerHandle = setTimeout(() => {
      sleepTimerHandle = null;
      set({ sleepTimerEndsAt: null, sleepTimerMinutes: null });
      get().fadeOutAndPause();
    }, delay);
  },

  fadeOutAndPause: async () => {
    if (sleepFadeInProgress || !get().isPlaying) {
      set({ isPlaying: false });
      return;
    }
    sleepFadeInProgress = true;
    const startVolume = get().volume;
    const steps = 32;
    try {
      for (let i = 1; i <= steps; i++) {
        await new Promise((r) => setTimeout(r, SLEEP_FADE_MS / steps));
        // The user took over (paused, or moved the slider up): stop fading.
        if (!get().isPlaying || get().volume > startVolume + 0.001) return;
        // Ease-out curve so the drop sounds even to the ear.
        const remaining = 1 - i / steps;
        set({ volume: startVolume * remaining * remaining });
      }
      set({ isPlaying: false });
    } finally {
      // Paused at the old level, so the next play isn't silent.
      if (get().volume <= startVolume) set({ volume: startVolume });
      sleepFadeInProgress = false;
    }
  },

  playVideo: async (video: VideoItem) => {
    saveActiveVideoSnapshot(video);
    syncVideoWatchUrl(video.id);

    // If already playing this exact video in MiniVideoPlayer, just expand it without resetting currentTime
    const existingVideo = get().currentVideo;
    if (
      existingVideo?.id === video.id &&
      get().streamVideoUrl &&
      !get().videoPlaybackError
    ) {
      set({
        isVideoWatchOpen: true,
        isMiniVideoPlayerOpen: false,
        isPlaying: true
      });
      return;
    }

    const token = ++activePlaybackToken;
    const savedEntry = useTasteStore
      .getState()
      .videoHistory.find((v) => v.id === video.id);
    const savedResumeTime =
      savedEntry?.resumeTimeSeconds &&
      savedEntry.resumeTimeSeconds > 5 &&
      (savedEntry.watchedPercentage || 0) < 95
        ? savedEntry.resumeTimeSeconds
        : 0;

    // Zero-wait synchronous cache check (when pre-warmed by card hover or Up-Next queue)
    const activeQuality = get().videoQuality;
    const instantCached = getCachedStream({
      videoId: video.id,
      quality: activeQuality,
      mode: 'video'
    });

    set({
      currentVideo: video,
      playbackMode: 'video',
      isPlaying: true,
      isBuffering: !instantCached?.videoUrl,
      isVideoWatchOpen: true,
      isMiniVideoPlayerOpen: false,
      videoPlaybackError: null,
      // Immediately set cached stream or clear previous video's stream so old video never bleeds through
      streamVideoUrl: instantCached?.videoUrl || null,
      streamAudioUrl: instantCached?.videoUrl
        ? instantCached.audioUrl || instantCached.videoUrl
        : null,
      audioTracks: instantCached?.audioTracks || [],
      selectedAudioTrackId: instantCached?.selectedAudioTrackId || null,
      captionTracks: instantCached?.captionTracks || [],
      selectedCaptionTrackId: null,
      resumedFromSeconds: savedResumeTime >= 5 ? savedResumeTime : null,
      currentTime: savedResumeTime,
      bufferedTime: 0,
      seekTarget: savedResumeTime > 0 ? { time: savedResumeTime, nonce: ++seekNonceCounter } : null,
      duration: video.duration || 180,
      isExpanded: false
    });

    try {
      applyDynamicThemeFromImage(video.thumbnailUrl);
    } catch {}

    // Record video play into dedicated Video Mode history (never pollute Music Mode history)
    useTasteStore.getState().recordVideoPlayback({
      id: video.id,
      title: video.title,
      channelName: video.channelName,
      channelId: video.channelId,
      channelIconUrl: video.channelIconUrl,
      duration: video.duration || 180,
      thumbnailUrl: video.thumbnailUrl,
      viewCountText: video.viewCount
    });

    if (instantCached?.videoUrl) {
      return;
    }

    try {
      const res = await resolveStream({
        videoId: video.id,
        quality: activeQuality,
        mode: 'video'
      });

      if (token === activePlaybackToken) {
        if (!res.videoUrl) {
          set({
            streamVideoUrl: null,
            streamAudioUrl: res.audioUrl || null,
            audioTracks: res.audioTracks || [],
            selectedAudioTrackId: res.selectedAudioTrackId || null,
            captionTracks: res.captionTracks || [],
            isBuffering: false,
            videoPlaybackError: 'Direct video stream could not be loaded. Tap Retry Stream below.'
          });
        } else {
          set({
            streamVideoUrl: res.videoUrl,
            streamAudioUrl: res.audioUrl || res.videoUrl,
            audioTracks: res.audioTracks || [],
            selectedAudioTrackId: res.selectedAudioTrackId || null,
            captionTracks: res.captionTracks || [],
            isBuffering: false,
            videoPlaybackError: null
          });
        }
      }
    } catch (err) {
      console.warn('[PlayerStore] Video stream resolution error:', err);
      if (token === activePlaybackToken) {
        set({
          isBuffering: false,
          videoPlaybackError: 'Stream resolution failed. Tap Retry Stream below.'
        });
      }
    }
  },

  hydrateCurrentVideo: (partial: Partial<VideoItem>) => {
    const existing = get().currentVideo;
    if (!existing) return;
    const updated: VideoItem = {
      ...existing,
      ...partial,
      id: existing.id
    };
    set({ currentVideo: updated });
    saveActiveVideoSnapshot(updated);
    if (updated.title && updated.title !== 'Loading video...') {
      useTasteStore.getState().recordVideoPlayback({
        id: updated.id,
        title: updated.title,
        channelName: updated.channelName,
        channelId: updated.channelId,
        channelIconUrl: updated.channelIconUrl,
        duration: updated.duration || get().duration || 180,
        thumbnailUrl: updated.thumbnailUrl,
        viewCountText: updated.viewCount
      });
    }
  },

  setVideoWatchOpen: (open: boolean) => {
    const currentVideo = get().currentVideo;
    if (open && currentVideo?.id) {
      syncVideoWatchUrl(currentVideo.id);
    } else if (!open) {
      syncVideoWatchUrl(null);
    }
    set({ isVideoWatchOpen: open });
  },

  setMiniVideoPlayerOpen: (open: boolean) => {
    set({ isMiniVideoPlayerOpen: open });
  },

  minimizeVideo: () => {
    syncVideoWatchUrl(null);
    set({ isVideoWatchOpen: false, isMiniVideoPlayerOpen: true });
  },

  closeVideo: () => {
    saveActiveVideoSnapshot(null);
    syncVideoWatchUrl(null);
    set({
      currentVideo: null,
      streamVideoUrl: null,
      isPlaying: false,
      isVideoWatchOpen: false,
      isMiniVideoPlayerOpen: false,
      // Back to music, or the next song would be treated as a video. The
      // video's audio URL goes too, so Play can't resume it as a song.
      playbackMode: 'music',
      streamAudioUrl: null,
      fallbackAudioUrl: null,
      activeStreamSpec: null
    });
  },

  retryVideoStream: async (fallbackQuality?: VideoQuality) => {
    const video = get().currentVideo;
    if (!video) return false;
    const savedTime = get().currentTime;
    const targetQuality = fallbackQuality || get().videoQuality;
    invalidateStreamCache(video.id);

    set({
      isBuffering: true,
      videoPlaybackError: null,
      videoQuality: targetQuality
    });

    try {
      const res = await resolveStream({
        videoId: video.id,
        quality: targetQuality,
        mode: 'video',
        audioTrackId: get().selectedAudioTrackId || undefined
      });

      if (res?.videoUrl) {
        set({
          streamVideoUrl: res.videoUrl,
          streamAudioUrl: res.audioUrl || res.videoUrl,
          audioTracks: res.audioTracks || get().audioTracks,
          selectedAudioTrackId: res.selectedAudioTrackId || get().selectedAudioTrackId,
          seekTarget: savedTime > 0 ? { time: savedTime, nonce: ++seekNonceCounter } : null,
          isBuffering: false,
          videoPlaybackError: null,
          isPlaying: true
        });
        return true;
      }
      set({ isBuffering: false });
      return false;
    } catch {
      set({ isBuffering: false });
      return false;
    }
  },

  listenAsMusic: async () => {
    const video = get().currentVideo;
    if (!video) return;

    const track: TrackMetadata = {
      id: video.id,
      title: video.title,
      artist: video.channelName,
      artistId: video.channelId,
      duration: video.duration,
      thumbnailUrl: video.thumbnailUrl,
      highResThumbnailUrl: video.thumbnailUrl
    };

    set({
      isVideoWatchOpen: false,
      isMiniVideoPlayerOpen: false,
      playbackMode: 'music',
      currentTrack: track,
      isExpanded: true
    });

    await get().playTrack(track);
  },

  loadLyricsForTrack: async (track: TrackMetadata, reqToken?: number) => {
    const activeOnly = get().selectedLyricsSource ?? undefined;
    set({
      isLyricsLoading: true,
      ...(activeOnly ? {} : { lyricsSourceStates: {} })
    });
    try {
      // Avoid passing the dummy 210s placeholder duration from cards without duration labels
      const rawDur = track.duration && track.duration !== 210 ? track.duration : (get().duration && get().duration !== 210 ? get().duration : 0);
      const data = await lyricsService.getLyrics(
        track.title,
        track.artist,
        rawDur,
        track.id,
        track.album || null,
        {
          only: activeOnly,
          onSource: (source, state) => {
            if (get().currentTrack?.id === track.id) {
              set((prev) => ({
                lyricsSourceStates: {
                  ...prev.lyricsSourceStates,
                  [source]: state
                }
              }));
            }
          }
        }
      );
      // Sequence token check: only apply lyrics if this request hasn't been superseded
      if ((reqToken === undefined || reqToken === activePlaybackToken) && get().currentTrack?.id === track.id) {
        set({ lyricsData: data, isLyricsLoading: false });
      }
    } catch (err) {
      console.warn('[OurTube Player] Lyrics load error:', err);
      if ((reqToken === undefined || reqToken === activePlaybackToken) && get().currentTrack?.id === track.id) {
        set({ lyricsData: null, isLyricsLoading: false });
      }
    }
  },

  setSelectedLyricsSource: async (source: LyricsSourceId | null) => {
    set({ selectedLyricsSource: source });
    rememberLyrics(get().currentTrack?.id, { source });
    const track = get().currentTrack;
    if (track) {
      await get().loadLyricsForTrack(track);
    }
  },

  setLyricsTimingOffsetMs: (offsetMs: number) => {
    const value = Math.max(-10000, Math.min(10000, Math.round(offsetMs)));
    set({ lyricsTimingOffsetMs: value });
    rememberLyrics(get().currentTrack?.id, { offsetMs: value });
  },

  reloadCurrentLyrics: async () => {
    const track = get().currentTrack;
    if (track) {
      await get().loadLyricsForTrack(track);
    }
  },

  toggleAutoplay: () => {
    const next = !get().autoplay;
    localStorage.setItem('ourtube_autoplay', String(next));
    set({ autoplay: next });
    if (next && get().currentTrack) {
      get().loadRadioQueue(get().currentTrack!.id);
    }
  },

  setPlayerStyle: (style: PlayerStyle) => {
    localStorage.setItem('koda_player_style', style);
    set({ playerStyle: style });
  },

  setAmbientBackground: (enabled: boolean) => {
    localStorage.setItem('koda_ambient_bg', String(enabled));
    set({ ambientBackground: enabled });
  },

  loadRadioQueue: async (trackId: string, mood?: string) => {
    const activeMood = mood || get().stationMood || 'All';
    if (mood) {
      set({ stationMood: mood });
    }
    if ((!get().autoplay && !mood) || isFetchingRadio) return;
    isFetchingRadio = true;
    try {
      const seed = get().queue.find((e) => e.track.id === trackId)?.track ?? get().currentTrack;
      let candidates = await radioFor(seed?.id === trackId ? seed : { id: trackId, title: '', artist: '' });
      const filterExplicit = localStorage.getItem('koda_filter_explicit') === 'true';
      if (filterExplicit) {
        candidates = candidates.filter((c) => !c.isExplicit);
      }

      if (activeMood === 'Familiar') {
        const taste = useTasteStore.getState();
        const knownArtists = new Set([
          ...taste.history.map((h) => h.artist.toLowerCase()),
          ...taste.likedTracks.map((t) => t.artist.toLowerCase()),
          ...taste.pickedArtists.map((a) => a.toLowerCase())
        ]);
        const familiar = candidates.filter((c) => knownArtists.has((c.artist || '').toLowerCase()));
        const rest = candidates.filter((c) => !knownArtists.has((c.artist || '').toLowerCase()));
        candidates = [...familiar, ...rest];
      } else if (activeMood === 'Discover') {
        const taste = useTasteStore.getState();
        const playedIds = new Set(taste.history.map((h) => h.trackId));
        const unplayed = candidates.filter((c) => !playedIds.has(c.id));
        const rest = candidates.filter((c) => playedIds.has(c.id));
        candidates = [...unplayed, ...rest];
      } else if (activeMood === 'Deep cuts') {
        candidates = [...candidates].reverse();
      }

      if (candidates.length > 0) {
        set((state) => {
          // If user explicitly switched station mood chip, refresh upcoming autoplay tier
          const baseQueue = mood
            ? state.queue.filter((entry, idx) => idx <= state.queueIndex || entry.tier !== 'autoplay')
            : state.queue;
          const maxPerArtist = activeMood === 'Discover' ? 1 : 2;
          const additional = extendStation(baseQueue, candidates, 25, maxPerArtist);
          return additional.length > 0 ? { queue: [...baseQueue, ...additional] } : {};
        });
      }
    } catch (err) {
      console.warn('[OurTube Player] loadRadioQueue error:', err);
    } finally {
      isFetchingRadio = false;
    }
  },

  preloadUpcomingTracks: async (tracks: TrackMetadata[]) => {
    for (const track of tracks) {
      if (!track?.id) continue;
      try {
        // Pre-resolve direct audio stream URLs in background so upcoming tracks play in 0ms
        prefetchStream({
          videoId: track.id,
          quality: get().videoQuality,
          mode: get().playbackMode
        }).catch(() => {});
      } catch {}
    }
  },

  _streamAndActivateTrack: async (track: TrackMetadata) => {
    const reqToken = ++activePlaybackToken;
    const highRes = sizedArtwork(track.highResThumbnailUrl || track.thumbnailUrl, 1200);
    const resolvedTrack: TrackMetadata = {
      ...track,
      highResThumbnailUrl: highRes
    };

    // A gapless join: the native engine is already playing this track, so
    // keep its stream instead of clearing it (which would stop the engine).
    const handoff = pendingGapless?.trackId === track.id ? pendingGapless : null;
    pendingGapless = null;

    // Synchronously clear previous track's audio & lyrics and mark play intent immediately
    // (so if the user clicks Pause while buffering, we honor isPlaying === false upon resolve)
    set({
      currentTrack: resolvedTrack,
      streamAudioUrl: handoff ? handoff.streamAudioUrl : null,
      streamVideoUrl: null,
      activeStreamSpec: handoff ? handoff.spec : null,
      fallbackAudioUrl: handoff ? handoff.fallbackAudioUrl : null,
      dacFailedForTrack: false,
      lyricsData: null,
      isLyricsLoading: true,
      lyricsSourceStates: {},
      // The source and timing picked for this song last time, if any.
      selectedLyricsSource: lyricsMemoryFor(resolvedTrack.id).source ?? null,
      lyricsTimingOffsetMs: lyricsMemoryFor(resolvedTrack.id).offsetMs ?? 0,
      isPlaying: true,
      isBuffering: !handoff,
      currentTime: 0,
      lastProgressAt: typeof performance !== 'undefined' ? performance.now() : 0,
      seekTarget: null,
      duration: track.duration || 0
    });

    // Fetch rich lyrics in background bound to this exact sequence token
    get().loadLyricsForTrack(resolvedTrack, reqToken);

    // Dynamically apply M3 Expressive theme extracted from album cover
    applyDynamicThemeFromImage(highRes);

    // Update OS MediaSession controls
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album || 'OurTube',
        artwork: [
          { src: highRes, sizes: '512x512', type: 'image/jpeg' },
          { src: highRes, sizes: '1200x1200', type: 'image/jpeg' }
        ]
      });
    }

    // Resolve the stream (or take the one already prepared for a gapless join).
    try {
      const playable =
        handoff ??
        (await resolvePlayableStream(track, get().playbackMode, get().videoQuality, get().playbackSpeed, () => reqToken !== activePlaybackToken));

      // Discard out-of-order responses if superseded by a newer track selection
      if (reqToken !== activePlaybackToken) {
        return;
      }

      if (playable) {
        set({
          streamAudioUrl: playable.streamAudioUrl,
          fallbackAudioUrl: playable.fallbackAudioUrl,
          streamVideoUrl: playable.streamVideoUrl,
          isPlaying: get().isPlaying,
          isBuffering: false,
          activeStreamSpec: playable.spec
        });

        // Record play into local taste profile once stream resolves
        useTasteStore.getState().recordPlayback(resolvedTrack, 0.1);

        // Pre-cache the next 2-3 tracks in the queue so they start at once
        const { queue, queueIndex } = get();
        const upcoming = queue.slice(queueIndex + 1, queueIndex + 4).map((e) => e.track);
        if (upcoming.length > 0) {
          get().preloadUpcomingTracks(upcoming);
        }
      } else {
        console.warn('[OurTube Player] No direct audio stream URL returned for:', track.id);
        set({ isBuffering: false });
      }
    } catch (err) {
      if (reqToken === activePlaybackToken) {
        console.warn('[OurTube Player] Stream resolution failed:', err);
        set({ isBuffering: false });
      }
    }
  },

  playTrack: async (track: TrackMetadata, newQueue?: TrackMetadata[], sourceTitle?: string) => {
    leaveVideoForMusic();
    let queue: QueueEntry[] = [];
    let queueIndex = 0;

    if (newQueue && newQueue.length > 0) {
      // Preserve upcoming user queue from the existing timeline
      const currentQueue = get().queue;
      const currentIndex = get().queueIndex;
      const preservedUserQueue = (currentIndex >= 0 && currentIndex < currentQueue.length)
        ? currentQueue.slice(currentIndex + 1).filter((e) => e.tier === 'user')
        : [];

      const clickedIndex = newQueue.findIndex((t) => t.id === track.id);
      const targetIndex = clickedIndex >= 0 ? clickedIndex : 0;
      const built = buildContextQueue(newQueue, targetIndex, sourceTitle, preservedUserQueue);
      queue = built.queue;
      queueIndex = built.queueIndex;
    } else {
      // Single track played (e.g. from Search): start new single track context and seed YouTube Music autoplay radio
      const built = buildOneOffQueue(track);
      queue = built.queue;
      queueIndex = built.queueIndex;
    }

    const unshuffledQueue = [...queue];
    if (get().isShuffled && queue.length > queueIndex + 2) {
      queue = shuffleUpcomingQueue(queue, queueIndex);
    }

    set({
      queue,
      unshuffledQueue,
      queueIndex
    });

    await get()._streamAndActivateTrack(track);

    // Autoplay Radio Extension: Seed YouTube Music watch-next radio ONLY when playing a single track (not a playlist)
    if (get().autoplay && (!newQueue || newQueue.length <= 1)) {
      get().loadRadioQueue(track.id);
    }
  },

  jumpToQueueIndex: async (index: number) => {
    leaveVideoForMusic();
    const { queue, queueIndex } = get();
    if (index < 0 || index >= queue.length) return;

    const { newQueue, newIndex, shouldPivotStation } = computeJump(queue, queueIndex, index);
    const targetTrack = newQueue[newIndex].track;

    set({
      queue: newQueue,
      queueIndex: newIndex
    });

    await get()._streamAndActivateTrack(targetTrack);

    if (shouldPivotStation) {
      get().loadRadioQueue(targetTrack.id);
    }
  },

  togglePlay: () => {
    const { currentTrack, streamAudioUrl, playbackMode, isPlaying: wasPlaying, isBuffering } = get();
    // A song is shown but has no stream (e.g. after a video was closed): load it.
    if (!wasPlaying && currentTrack && !streamAudioUrl && playbackMode === 'music' && !isBuffering) {
      get()._streamAndActivateTrack(currentTrack);
      return;
    }
    const isPlaying = !get().isPlaying;
    set({
      isPlaying,
      lastProgressAt: typeof performance !== 'undefined' ? performance.now() : 0
    });
  },

  seek: (time: number) => {
    const clamped = Math.max(0, time);
    set({
      currentTime: clamped,
      lastProgressAt: typeof performance !== 'undefined' ? performance.now() : 0,
      seekTarget: { time: clamped, nonce: ++seekNonceCounter }
    });
  },

  setVolume: (volume: number) => {
    set({ volume: Math.max(0, Math.min(1, volume)), isMuted: false });
  },

  toggleMute: () => {
    set((state) => ({ isMuted: !state.isMuted }));
  },

  nextTrack: async () => {
    const { queue, queueIndex, repeatMode, autoplay } = get();
    if (queue.length === 0) return;

    if (repeatMode === 'one' && get().currentTrack) {
      get().seek(0);
      set({ isPlaying: true });
      return;
    }

    let nextIndex = queueIndex + 1;
    if (nextIndex >= queue.length) {
      if (repeatMode === 'all') {
        // Cycle back to the first context or user entry
        const firstPlayable = queue.findIndex((e) => e.tier === 'context' || e.tier === 'user');
        nextIndex = firstPlayable !== -1 ? firstPlayable : 0;
        set({ queueIndex: nextIndex });
        await get()._streamAndActivateTrack(queue[nextIndex].track);
        return;
      } else if (autoplay) {
        // Extend radio queue ONLY when queue is genuinely exhausted
        const lastEntry = queue[queue.length - 1];
        if (lastEntry) {
          const candidates = await radioFor(lastEntry.track);
          let extendedQueue: QueueEntry[] = [];
          set((state) => {
            const additional = extendStation(state.queue, candidates, 25);
            if (additional.length > 0) {
              extendedQueue = [...state.queue, ...additional];
              return { queue: extendedQueue, queueIndex: nextIndex };
            }
            return {};
          });
          if (extendedQueue.length > nextIndex) {
            await get()._streamAndActivateTrack(extendedQueue[nextIndex].track);
            return;
          }
        }
        set({ isPlaying: false });
        return;
      } else {
        set({ isPlaying: false });
        return;
      }
    }

    // Autoplay pre-fetch guard (YouTube Music / BitChord alignment):
    // Only pre-fetch next radio tracks if:
    // 1. autoplay is ON
    // 2. repeatMode is 'off' (repeat-all loops the playlist)
    // 3. NO remaining upcoming context tracks exist in the queue (playlist has finished)
    const remainingContext = queue.slice(nextIndex).filter((e) => e.tier === 'context');
    if (autoplay && repeatMode === 'off' && remainingContext.length === 0 && nextIndex >= queue.length - 2) {
      const currentTrackId = queue[nextIndex]?.track.id || queue[0]?.track.id;
      if (currentTrackId) {
        get().loadRadioQueue(currentTrackId);
      }
    }

    set({ queueIndex: nextIndex });
    await get()._streamAndActivateTrack(queue[nextIndex].track);
  },

  prevTrack: async () => {
    const { queue, queueIndex, currentTime } = get();
    if (currentTime > 3) {
      get().seek(0);
      return;
    }
    if (queue.length === 0) return;

    let prevIndex = queueIndex - 1;
    if (prevIndex < 0) {
      prevIndex = queue.length - 1;
    }

    set({ queueIndex: prevIndex });
    await get()._streamAndActivateTrack(queue[prevIndex].track);
  },

  setPlaybackMode: (mode: PlaybackMode) => {
    const current = get().currentTrack;
    const savedTime = get().currentTime;
    set({ playbackMode: mode });
    if (current) {
      resolveStream({
        videoId: current.id,
        quality: get().videoQuality,
        mode
      }).then((res) => {
        const latestTime = get().currentTime || savedTime;
        set({
          streamAudioUrl: res.audioUrl || get().streamAudioUrl,
          streamVideoUrl: res.videoUrl || null,
          seekTarget: latestTime > 0.5 ? { time: latestTime, nonce: ++seekNonceCounter } : get().seekTarget
        });
      });
    }
  },

  setVideoQuality: (quality: VideoQuality) => {
    try {
      localStorage.setItem('koda_video_quality', quality);
    } catch {}
    const preservedTime = get().currentTime;
    set({ videoQuality: quality, isBuffering: true });
    const currentVideoId = get().currentVideo?.id || (get().playbackMode === 'video' ? get().currentTrack?.id : null);
    if (currentVideoId) {
      resolveStream({
        videoId: currentVideoId,
        quality,
        mode: 'video',
        audioTrackId: get().selectedAudioTrackId || undefined
      })
        .then((res) => {
          if (res.videoUrl) {
            const latestTime = get().currentTime || preservedTime;
            set({
              streamVideoUrl: res.videoUrl,
              streamAudioUrl: res.audioUrl || res.videoUrl,
              audioTracks: res.audioTracks || get().audioTracks,
              seekTarget: latestTime > 0 ? { time: latestTime, nonce: ++seekNonceCounter } : null,
              isBuffering: false
            });
          } else {
            set({ isBuffering: false });
          }
        })
        .catch(() => {
          set({ isBuffering: false });
        });
    } else {
      set({ isBuffering: false });
    }
  },

  toggleRepeat: () => {
    const modes: RepeatMode[] = ['off', 'all', 'one'];
    const currentIdx = modes.indexOf(get().repeatMode);
    const nextMode = modes[(currentIdx + 1) % modes.length];
    set({ repeatMode: nextMode });
  },

  toggleShuffle: () => {
    set((state) => {
      const nextShuffled = !state.isShuffled;
      if (nextShuffled) {
        const unshuffled = state.unshuffledQueue || [...state.queue];
        const shuffled = shuffleUpcomingQueue(state.queue, state.queueIndex);
        return {
          isShuffled: true,
          unshuffledQueue: unshuffled,
          queue: shuffled
        };
      } else {
        if (state.unshuffledQueue && state.currentTrack) {
          const currentId = state.currentTrack.id;
          const restoredIdx = state.unshuffledQueue.findIndex((e) => e.track.id === currentId);
          if (restoredIdx !== -1) {
            return {
              isShuffled: false,
              queue: state.unshuffledQueue,
              queueIndex: restoredIdx,
              unshuffledQueue: null
            };
          }
        }
        return { isShuffled: false, unshuffledQueue: null };
      }
    });
  },

  setExpanded: (expanded: boolean) => {
    set({ isExpanded: expanded });
  },

  setLyricsOpen: (open: boolean) => {
    set({ isLyricsOpen: open, isQueueOpen: open ? false : get().isQueueOpen });
  },

  setQueueOpen: (open: boolean) => {
    set({ isQueueOpen: open, isLyricsOpen: open ? false : get().isLyricsOpen });
  },

  addToQueue: (track: TrackMetadata, playNext: boolean = false) => {
    const { queue, queueIndex } = get();
    const result = addToUserQueue(queue, queueIndex, track, playNext);
    set({ queue: result.queue });
  },

  clearUserQueue: () => {
    const { queue, queueIndex } = get();
    const cleared = clearUpcomingUserQueue(queue, queueIndex);
    set({ queue: cleared });
  },

  moveQueueEntry: (from: number, to: number) => {
    const { queue, queueIndex } = get();
    set({ queue: moveUpcomingEntry(queue, queueIndex, from, to), unshuffledQueue: null });
  },

  playQueueEntryNext: (index: number) => {
    const { queue, queueIndex } = get();
    set({ queue: playEntryNext(queue, queueIndex, index) });
  },

  shuffleUpcoming: () => {
    const { queue, queueIndex } = get();
    set({ queue: shuffleUpcomingQueue(queue, queueIndex) });
  },

  clearUpcomingQueue: () => {
    const { queue, queueIndex } = get();
    set({ queueUndo: { queue, queueIndex, label: 'Queue cleared' }, queue: clearUpcoming(queue, queueIndex) });
  },

  undoQueueChange: () => {
    const undo = get().queueUndo;
    if (!undo) return;
    const current = get().currentTrack?.id;
    // Only restore while the same song is playing; otherwise the positions no longer match.
    if (current && undo.queue[undo.queueIndex]?.track.id === current) {
      set({ queue: undo.queue, queueIndex: undo.queueIndex, queueUndo: null });
    } else {
      set({ queueUndo: null });
    }
  },

  removeFromQueue: (index: number) => {
    const before = get();
    if (index !== before.queueIndex && before.queue[index]) {
      set({
        queueUndo: {
          queue: before.queue,
          queueIndex: before.queueIndex,
          label: `Removed “${before.queue[index].track.title}”`
        }
      });
    }
    set((state) => {
      const newQueue = [...state.queue];
      newQueue.splice(index, 1);
      let newQueueIndex = state.queueIndex;
      if (index < state.queueIndex) {
        newQueueIndex = Math.max(0, state.queueIndex - 1);
      } else if (newQueueIndex >= newQueue.length) {
        newQueueIndex = Math.max(0, newQueue.length - 1);
      }
      return { queue: newQueue, queueIndex: newQueueIndex };
    });
  },

  updatePlaybackProgress: (currentTime: number, duration: number, bufferedTime?: number) => {
    if (skippedInARow && currentTime > 2) skippedInARow = 0;
    if (duration > 0) rememberDuration(get().currentTrack?.id, duration);
    set({
      currentTime,
      lastProgressAt: typeof performance !== 'undefined' ? performance.now() : 0,
      duration: duration || get().duration,
      ...(bufferedTime !== undefined ? { bufferedTime } : {})
    });
  },

  setBuffering: (isBuffering: boolean) => {
    set({ isBuffering });
  }
}));

/**
 * Picking a song while a video from Video mode is open (full screen or in the
 * mini video player) means "play music now". Without this, `playbackMode`
 * stayed 'video' after any video: songs were resolved as videos, the audio
 * element ignored them and the music mini player stayed hidden.
 * (`playVideo` is the only thing that enters video mode.)
 */
function leaveVideoForMusic(): void {
  const s = usePlayerStore.getState();
  if (s.playbackMode !== 'video') return;
  saveActiveVideoSnapshot(null);
  syncVideoWatchUrl(null);
  usePlayerStore.setState({
    playbackMode: 'music',
    currentVideo: null,
    streamVideoUrl: null,
    isVideoWatchOpen: false,
    isMiniVideoPlayerOpen: false,
    videoPlaybackError: null
  });
}

// ---- Session restore -------------------------------------------------------
// The queue, current track and position are saved every few seconds and
// brought back (paused) on the next launch.

const SESSION_KEY = 'ourtube_last_session_v1';
const SESSION_SAVE_MS = 4000;
const SESSION_MAX_QUEUE = 300;

interface SavedSession {
  version: 1;
  savedAt: number;
  queue: QueueEntry[];
  queueIndex: number;
  trackId: string;
  position: number;
  duration: number;
}

let sessionSaveTimer: number | null = null;
let sessionRestored = false;

function saveSessionNow(): void {
  const { queue, queueIndex, currentTrack, currentTime, duration, playbackMode } =
    usePlayerStore.getState();
  if (!currentTrack || playbackMode !== 'music' || queue.length === 0) return;
  // Keep a window around the current track so a long station stays small.
  const start = Math.max(0, queueIndex - 50);
  const kept = queue.slice(start, start + SESSION_MAX_QUEUE);
  const session: SavedSession = {
    version: 1,
    savedAt: Date.now(),
    queue: kept,
    queueIndex: queueIndex - start,
    trackId: currentTrack.id,
    position: Math.max(0, currentTime || 0),
    duration: duration || currentTrack.duration || 0
  };
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Storage full or unavailable: restoring is best effort.
  }
}

if (typeof window !== 'undefined') {
  usePlayerStore.subscribe((state, prev) => {
    if (!sessionRestored) return; // don't overwrite the saved session before it is read
    const changed =
      state.currentTrack !== prev.currentTrack ||
      state.queue !== prev.queue ||
      state.queueIndex !== prev.queueIndex ||
      state.isPlaying !== prev.isPlaying ||
      Math.abs(state.currentTime - prev.currentTime) > 0.5;
    if (!changed || sessionSaveTimer !== null) return;
    sessionSaveTimer = window.setTimeout(() => {
      sessionSaveTimer = null;
      saveSessionNow();
    }, SESSION_SAVE_MS);
  });
  window.addEventListener('beforeunload', saveSessionNow);
}

/**
 * Brings back the last queue and track, paused at the saved position.
 * Call once at startup; does nothing if something is already playing.
 */
export async function restoreLastSession(): Promise<boolean> {
  if (sessionRestored) return false;
  sessionRestored = true;
  if (usePlayerStore.getState().currentTrack) return false;

  let session: SavedSession | null = null;
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    session = raw ? (JSON.parse(raw) as SavedSession) : null;
  } catch {
    session = null;
  }
  if (!session || session.version !== 1 || !Array.isArray(session.queue)) return false;
  const entry = session.queue[session.queueIndex];
  if (!entry?.track?.id || entry.track.id !== session.trackId) return false;

  const store = usePlayerStore.getState();
  usePlayerStore.setState({ queue: session.queue, queueIndex: session.queueIndex });
  const activation = store._streamAndActivateTrack(entry.track);
  // _streamAndActivateTrack marks play intent synchronously; take it back
  // before the stream resolves so the track loads paused at the saved spot.
  // A position in the last 5 s restarts the track instead.
  const nearEnd = session.duration > 0 && session.position > session.duration - 5;
  const resumeAt = nearEnd ? 0 : session.position;
  usePlayerStore.setState({
    isPlaying: false,
    currentTime: resumeAt,
    seekTarget: resumeAt > 0.5 ? { time: resumeAt, nonce: ++seekNonceCounter } : null
  });
  await activation;
  return true;
}
