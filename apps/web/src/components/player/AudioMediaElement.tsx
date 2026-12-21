import React, { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  usePlayerStore,
  SLEEP_END_OF_TRACK,
  peekNextTrack,
  resolvePlayableStream,
  setGaplessHandoff,
  type PlayableStream
} from '../../store/playerStore';
import { currentDeviceMode, useSettingsStore } from '../../store/settingsStore';
import { getCachedStream, unwrapDesktopStreamUrl } from '../../api/streamResolver';
import { attachAudioElement } from '../../audio/audioBands';

const isTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__);

export const AudioMediaElement: React.FC = () => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const preloadAudioRef = useRef<HTMLAudioElement | null>(null);
  const isAdvancingRef = useRef<boolean>(false);
  const isSwitchingAudioRef = useRef<boolean>(false);
  const lastDacUrlRef = useRef<string | null>(null);
  const activeDacSessionRef = useRef<number>(0);
  const lastAppliedSeekNonceRef = useRef<number>(0);
  const pendingHtmlSeekRef = useRef<number | null>(null);
  const fadeInTimerRef = useRef<number | null>(null);
  const stallTimerRef = useRef<number | null>(null);

  const {
    currentTrack,
    streamAudioUrl,
    fallbackAudioUrl,
    activeStreamSpec,
    dacFailedForTrack,
    isPlaying,
    volume,
    isMuted,
    seekTarget,
    playbackSpeed,
    playbackMode,
    repeatMode,
    queue,
    queueIndex,
    updatePlaybackProgress,
    setBuffering,
    nextTrack,
    prevTrack,
    seek,
    setActiveStreamSpec,
    downgradeDacToStandardFallback,
    recoverFromStreamError,
    markStreamHealthy,
    playbackNotice,
    setPlaybackNotice
  } = usePlayerStore();

  const { audioNormalization, crossfadeEnabled, crossfadeDuration, dacBitPerfectExclusive, outputDeviceId, gapless } =
    useSettingsStore();

  // The native engine plays lossless streams in bit-perfect mode, and every
  // song when a specific output device is picked (the webview can only play
  // to the Windows default). Music mode at 1.0x only; never after it failed.
  const nativeRoute = isTauri && outputDeviceId !== null;
  const isDacActive = Boolean(
    isTauri &&
      ((dacBitPerfectExclusive && activeStreamSpec?.isLossless) || nativeRoute) &&
      !dacFailedForTrack &&
      playbackMode === 'music' &&
      playbackSpeed === 1 &&
      streamAudioUrl
  );

  // Gapless: the next track, already resolved and handed to the native engine.
  const gaplessRef = useRef<{ trackId: string; dacUrl: string; playable: PlayableStream } | null>(null);
  const gaplessPreparedForRef = useRef<string | null>(null);

  /** Resolves the next track ahead of time; hands it to the native engine when it will play there. */
  const prepareNextTrack = async (forTrackId: string, viaNative: boolean) => {
    if (gaplessPreparedForRef.current === forTrackId) return;
    gaplessPreparedForRef.current = forTrackId;
    const next = peekNextTrack();
    if (!next) return;
    const st = usePlayerStore.getState();
    const playable = await resolvePlayableStream(next, 'music', st.videoQuality, st.playbackSpeed).catch(() => null);
    if (!playable || !viaNative || usePlayerStore.getState().currentTrack?.id !== forTrackId) return;
    const s = useSettingsStore.getState();
    const nextIsNative = (s.dacBitPerfectExclusive && playable.spec.isLossless) || s.outputDeviceId !== null;
    if (!nextIsNative) return;
    const dacUrl = playable.spec.isLossless ? unwrapDesktopStreamUrl(playable.streamAudioUrl) : playable.streamAudioUrl;
    gaplessRef.current = { trackId: next.id, dacUrl, playable };
    invoke('dac_queue_next', { url: dacUrl }).catch(() => {
      gaplessRef.current = null;
    });
  };

  const isDacActiveRef = useRef(isDacActive);
  isDacActiveRef.current = isDacActive;

  const getNormalizedTargetVolume = (rawVol: number, muted: boolean) => {
    if (muted) return 0;
    const clamped = Math.max(0, Math.min(1, rawVol));
    if (!audioNormalization) return clamped;
    // Soft knee loudness normalization curve: compresses peak ceiling & lifts quiet floor
    return Math.min(0.92, Math.pow(clamped, 0.85) * 0.92);
  };

  // Track completion handler (reads latest store state so single-mount listeners stay fresh)
  const handleEndedRef = useRef<() => void>(() => {});
  handleEndedRef.current = () => {
    const store = usePlayerStore.getState();
    const activeDac = isDacActiveRef.current;

    // Sleep timer set to "end of this track": stop here instead of advancing.
    if (store.sleepTimerMinutes === SLEEP_END_OF_TRACK) {
      store.setSleepTimer(null);
      usePlayerStore.setState({ isPlaying: false });
      return;
    }

    if (store.repeatMode === 'one') {
      if (activeDac) {
        invoke('dac_seek', { positionSec: 0 }).catch(() => {});
        invoke('dac_resume').catch(() => {});
      } else {
        const audio = audioRef.current;
        if (audio) {
          audio.currentTime = 0;
          audio.volume = getNormalizedTargetVolume(store.volume, store.isMuted);
          audio.play().catch(() => {});
        }
      }
      return;
    }

    // Record 1.0 completion rate when track finishes naturally
    if (store.currentTrack) {
      import('../../store/tasteStore')
        .then(({ useTasteStore }) => {
          if (store.currentTrack) {
            useTasteStore.getState().recordPlayback(store.currentTrack, 1.0);
          }
        })
        .catch(() => {});
    }

    if (isAdvancingRef.current) return;
    isAdvancingRef.current = true;

    store.nextTrack().finally(() => {
      setTimeout(() => {
        isAdvancingRef.current = false;
      }, 800);
    });
  };

  // 1. Single-mount Native DAC Bit-Perfect Engine Listener
  useEffect(() => {
    if (!isTauri) return;

    let cancelled = false;
    let unlistenFn: (() => void) | null = null;

    listen<any>('dac-state', (event) => {
      const state = event.payload;
      if (!state) return;

      // Discard events belonging to old/stopped playback threads
      if (
        typeof state.sessionId === 'number' &&
        activeDacSessionRef.current !== 0 &&
        state.sessionId !== activeDacSessionRef.current
      ) {
        return;
      }

      const store = usePlayerStore.getState();
      const exclusivePref = currentDeviceMode() === 'exclusive';

      // A non-lossless song routed to a chosen device: report the device only.
      if (store.activeStreamSpec && !store.activeStreamSpec.isLossless && Number(state.sampleRate) > 0) {
        const outputMode: 'WASAPI Exclusive (Bit-Perfect)' | 'WASAPI Shared' = String(state.mode || '').includes('Exclusive')
          ? 'WASAPI Exclusive (Bit-Perfect)'
          : 'WASAPI Shared';
        const badgeText = state.dsp ? '256k AAC • EQ' : '256k AAC • STUDIO';
        if (
          store.activeStreamSpec.dacDeviceName !== state.deviceName ||
          store.activeStreamSpec.outputMode !== outputMode ||
          store.activeStreamSpec.badgeText !== badgeText
        ) {
          store.setActiveStreamSpec({ ...store.activeStreamSpec, dacDeviceName: state.deviceName, outputMode, badgeText });
        }
      }

      // sampleRate 0 = the engine hasn't opened the device yet; keep the
      // addon's own description until the real output format is known.
      if (store.activeStreamSpec?.isLossless && Number(state.sampleRate) > 0) {
        const sr = state.sampleRate || store.activeStreamSpec.sampleRate || 44100;
        const bd = state.bitDepth || store.activeStreamSpec.bitDepth || 16;
        const rateKhz = (sr / 1000).toFixed(sr % 1000 === 0 ? 0 : 1);
        const isHiRes = bd >= 24 || sr >= 88200;
        const isExclusive =
          exclusivePref && (state.mode ? String(state.mode).includes('Exclusive') : true);
        const outputMode: 'WASAPI Exclusive (Bit-Perfect)' | 'WASAPI Shared' = isExclusive
          ? 'WASAPI Exclusive (Bit-Perfect)'
          : 'WASAPI Shared';
        const codec = store.activeStreamSpec.codec || 'FLAC';
        // The equalizer changes the samples, so the output isn't bit-perfect while it's on.
        const tail = state.dsp ? 'EQ' : isExclusive ? 'BIT-PERFECT' : isHiRes ? 'HI-RES' : 'LOSSLESS';
        const badgeText = `${bd}-BIT / ${rateKhz}KHZ ${codec} • ${tail}`;
        const shortBadgeText = state.dsp || isExclusive ? `${bd}-BIT ${codec} • ${tail}` : `${bd}-BIT ${codec}`;

        if (
          store.activeStreamSpec.badgeText !== badgeText ||
          store.activeStreamSpec.sampleRate !== sr ||
          store.activeStreamSpec.bitDepth !== bd ||
          store.activeStreamSpec.dacDeviceName !== state.deviceName ||
          store.activeStreamSpec.outputMode !== outputMode
        ) {
          store.setActiveStreamSpec({
            ...store.activeStreamSpec,
            sampleRate: sr,
            bitDepth: bd,
            dacDeviceName: state.deviceName || store.activeStreamSpec.dacDeviceName,
            outputMode,
            badgeText,
            shortBadgeText
          });
        }
      }

      if (state.error) {
        console.warn('[OurTube DAC] Engine error, downgrading cleanly to standard audio:', state.error);
        activeDacSessionRef.current = 0;
        lastDacUrlRef.current = null;
        store.setBuffering(false);
        store.downgradeDacToStandardFallback({ from: 'dac', reason: String(state.error) });
        return;
      }

      if (state.playing || state.paused) {
        const cur = Number(state.positionSec) || 0;
        const dur = Number(state.durationSec) || store.currentTrack?.duration || 0;
        store.updatePlaybackProgress(cur, dur);
        store.setBuffering(false);
        // 25 s before the end, open the next track so the engine can join it without a gap.
        if (state.playing && dur > 30 && dur - cur < 25 && store.currentTrack && useSettingsStore.getState().gapless) {
          void prepareNextTrack(store.currentTrack.id, true);
        }
      }

      if (state.ended) {
        handleEndedRef.current();
      }
    })
      .then((unlisten) => {
        if (cancelled) {
          unlisten();
        } else {
          unlistenFn = unlisten;
        }
      })
      .catch((err) => {
        console.warn('[OurTube DAC] Listen error:', err);
      });

    // The engine carried on into the queued next track: move the app along
    // with it, keeping the running stream (no restart, no gap).
    let unlistenAdvanced: (() => void) | null = null;
    listen<{ sessionId: number; url: string; durationSec: number }>('dac-advanced', (event) => {
      const h = gaplessRef.current;
      gaplessRef.current = null;
      if (!h || event.payload.sessionId !== activeDacSessionRef.current || event.payload.url !== h.dacUrl) return;
      const store = usePlayerStore.getState();
      if (store.currentTrack) {
        const finished = store.currentTrack;
        import('../../store/tasteStore')
          .then(({ useTasteStore }) => useTasteStore.getState().recordPlayback(finished, 1.0))
          .catch(() => {});
      }
      // The new track's stream URL is the one already playing in the engine.
      lastDacUrlRef.current = h.playable.streamAudioUrl;
      setGaplessHandoff({ ...h.playable, trackId: h.trackId });
      void store.nextTrack();
    })
      .then((un) => {
        if (cancelled) un();
        else unlistenAdvanced = un;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (unlistenFn) unlistenFn();
      if (unlistenAdvanced) unlistenAdvanced();
    };
  }, []);

  // A different next track (queue edited, shuffle, repeat changed): forget the prepared one.
  useEffect(() => {
    if (!isTauri) return;
    return usePlayerStore.subscribe((s, prev) => {
      if (s.queue === prev.queue && s.queueIndex === prev.queueIndex && s.repeatMode === prev.repeatMode) return;
      const next = peekNextTrack();
      if (gaplessRef.current && gaplessRef.current.trackId !== next?.id) {
        gaplessRef.current = null;
        invoke('dac_clear_next').catch(() => {});
      }
      if (s.currentTrack?.id !== prev.currentTrack?.id || gaplessRef.current === null) {
        gaplessPreparedForRef.current = null;
      }
    });
  }, []);

  // 2. Playback activation: Clean handoff between Native DAC engine and HTML5 <audio>
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    if (fadeInTimerRef.current) {
      window.clearInterval(fadeInTimerRef.current);
      fadeInTimerRef.current = null;
    }

    if (!streamAudioUrl || playbackMode !== 'music') {
      if (isTauri && (lastDacUrlRef.current || activeDacSessionRef.current !== 0)) {
        activeDacSessionRef.current = 0;
        lastDacUrlRef.current = null;
        invoke('dac_stop').catch(() => {});
      }
      if (audio.src) {
        isSwitchingAudioRef.current = true;
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
        window.setTimeout(() => {
          isSwitchingAudioRef.current = false;
        }, 0);
      }
      return;
    }

    if (isDacActive) {
      // Switching into Native DAC mode: pause & strip HTML5 <audio> without triggering onPause store sync
      if (audio.src) {
        const htmlResume = audio.currentTime;
        if (htmlResume > 0.5 && usePlayerStore.getState().currentTime <= 0.5) {
          pendingHtmlSeekRef.current = htmlResume;
        }
        isSwitchingAudioRef.current = true;
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
        window.setTimeout(() => {
          isSwitchingAudioRef.current = false;
        }, 0);
      }

      if (lastDacUrlRef.current !== streamAudioUrl) {
        const wantPaused = !usePlayerStore.getState().isPlaying;
        const resumeAt = usePlayerStore.getState().currentTime;
        lastDacUrlRef.current = streamAudioUrl;
        setBuffering(true);
        console.log('[OurTube DAC] Starting bit-perfect WASAPI exclusive stream:', streamAudioUrl);
        invoke('dac_set_volume', {
          volume: getNormalizedTargetVolume(
            usePlayerStore.getState().volume,
            usePlayerStore.getState().isMuted
          )
        }).catch(() => {});
        invoke<number>('dac_play', {
          // Lossless: the engine fetches the original link itself. YouTube
          // audio goes through the local stream server, which pages it in
          // the chunks googlevideo serves reliably.
          url: usePlayerStore.getState().activeStreamSpec?.isLossless
            ? unwrapDesktopStreamUrl(streamAudioUrl)
            : streamAudioUrl,
          exclusive: currentDeviceMode() === 'exclusive',
          startPaused: wantPaused
        })
          .then((sessionId) => {
            if (lastDacUrlRef.current !== streamAudioUrl) {
              // Superseded before start
              invoke('dac_stop').catch(() => {});
              return;
            }
            activeDacSessionRef.current = sessionId;
            if (resumeAt > 0.5) {
              invoke('dac_seek', { positionSec: resumeAt }).catch(() => {});
            }
            // Re-sync pause state in case user toggled while invoke was in-flight
            if (!usePlayerStore.getState().isPlaying) {
              invoke('dac_pause').catch(() => {});
            }
          })
          .catch((err) => {
            console.warn('[OurTube DAC] Play error, downgrading cleanly:', err);
            activeDacSessionRef.current = 0;
            lastDacUrlRef.current = null;
            setBuffering(false);
            downgradeDacToStandardFallback({ from: 'dac', reason: String(err) });
          });
      }
      return;
    }

    // Standard HTML5 <audio> mode: stop any active Rust DAC engine cleanly
    let resumeFromDac = 0;
    if (isTauri && (lastDacUrlRef.current || activeDacSessionRef.current !== 0)) {
      resumeFromDac = usePlayerStore.getState().currentTime;
      activeDacSessionRef.current = 0;
      lastDacUrlRef.current = null;
      invoke('dac_stop').catch(() => {});
    }

    const storeNow = usePlayerStore.getState();
    const targetVol = getNormalizedTargetVolume(storeNow.volume, storeNow.isMuted);

    if (audio.src !== streamAudioUrl) {
      isSwitchingAudioRef.current = true;
      if (resumeFromDac > 0.5) {
        pendingHtmlSeekRef.current = resumeFromDac;
      }
      audio.src = streamAudioUrl;
      audio.playbackRate = storeNow.playbackSpeed || 1;
      audio.load();
      window.setTimeout(() => {
        isSwitchingAudioRef.current = false;
      }, 0);

      // Reset volume cleanly; apply smooth fade-in only if crossfade enabled and starting fresh
      if (
        crossfadeEnabled &&
        crossfadeDuration > 0 &&
        !storeNow.isMuted &&
        targetVol > 0 &&
        resumeFromDac <= 0.5
      ) {
        const steps = 12;
        const stepMs = Math.min(150, (crossfadeDuration * 1000) / (steps * 2));
        let step = 1;
        audio.volume = targetVol * 0.15;
        fadeInTimerRef.current = window.setInterval(() => {
          step += 1;
          if (!audioRef.current || step >= steps) {
            if (audioRef.current) {
              audioRef.current.volume = getNormalizedTargetVolume(
                usePlayerStore.getState().volume,
                usePlayerStore.getState().isMuted
              );
            }
            if (fadeInTimerRef.current) {
              window.clearInterval(fadeInTimerRef.current);
              fadeInTimerRef.current = null;
            }
            return;
          }
          const curTarget = getNormalizedTargetVolume(
            usePlayerStore.getState().volume,
            usePlayerStore.getState().isMuted
          );
          audioRef.current.volume = Math.max(
            0,
            Math.min(1, curTarget * (0.15 + 0.85 * (step / steps)))
          );
        }, stepMs);
      } else {
        audio.volume = targetVol;
      }
    }

    if (storeNow.isPlaying) {
      audio.play().catch((err) => {
        if (err?.name !== 'AbortError') {
          console.warn('[OurTube Audio] Playback autoplay interrupted:', err);
        }
      });
    } else if (!audio.paused) {
      audio.pause();
    }

    return () => {
      if (fadeInTimerRef.current) {
        window.clearInterval(fadeInTimerRef.current);
        fadeInTimerRef.current = null;
      }
    };
  }, [streamAudioUrl, playbackMode, isDacActive]);

  // 3. Handle Play/Pause transitions strictly
  useEffect(() => {
    if (!streamAudioUrl || playbackMode !== 'music') return;

    if (isDacActive) {
      if (activeDacSessionRef.current !== 0) {
        if (isPlaying) {
          invoke('dac_resume').catch(() => {});
        } else {
          invoke('dac_pause').catch(() => {});
        }
      }
      return;
    }

    const audio = audioRef.current;
    if (!audio || !audio.src) return;

    if (isPlaying) {
      if (audio.paused) {
        audio.play().catch((err) => {
          if (err?.name !== 'AbortError') {
            console.warn('[OurTube Audio] Play error:', err);
          }
        });
      }
    } else {
      if (!audio.paused) {
        audio.pause();
      }
    }
  }, [isPlaying, isDacActive, playbackMode, streamAudioUrl]);

  // 4. Handle Volume, Mute & Normalization for both engines. The DAC engine
  // applies it as software gain; at 100% its output stays bit-perfect.
  useEffect(() => {
    const target = getNormalizedTargetVolume(volume, isMuted);
    const audio = audioRef.current;
    if (audio) {
      audio.volume = target;
    }
    if (isTauri) {
      invoke('dac_set_volume', { volume: target }).catch(() => {});
    }
  }, [volume, isMuted, audioNormalization]);

  // 5. Sync Playback Speed in HTML5 Music Mode + Loop Attribute
  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.playbackRate = playbackSpeed || 1;
      audio.loop = repeatMode === 'one';
    }
  }, [playbackSpeed, repeatMode]);

  // 6. Handle Explicit Programmatic Seek via `seekTarget.nonce` (ZERO seek-storm loop!)
  useEffect(() => {
    if (!seekTarget || seekTarget.nonce === lastAppliedSeekNonceRef.current) return;
    if (playbackMode !== 'music') return;

    lastAppliedSeekNonceRef.current = seekTarget.nonce;
    const targetTime = Math.max(0, seekTarget.time);

    if (isDacActive) {
      if (activeDacSessionRef.current !== 0) {
        invoke('dac_seek', { positionSec: targetTime }).catch(() => {});
      }
      return;
    }

    const audio = audioRef.current;
    if (!audio || !streamAudioUrl || !audio.src) {
      pendingHtmlSeekRef.current = targetTime;
      return;
    }

    if (audio.readyState === 0) {
      pendingHtmlSeekRef.current = targetTime;
      return;
    }

    if (Math.abs(audio.currentTime - targetTime) > 0.15) {
      audio.currentTime = targetTime;
    }
  }, [seekTarget, isDacActive, streamAudioUrl, playbackMode]);

  // 7. Wire OS / Hardware Media Session Controls for Music Mode
  useEffect(() => {
    if (playbackMode !== 'music' || !currentTrack || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
      navigator.mediaSession.setActionHandler('play', () => {
        if (!usePlayerStore.getState().isPlaying) {
          usePlayerStore.getState().togglePlay();
        }
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        if (usePlayerStore.getState().isPlaying) {
          usePlayerStore.getState().togglePlay();
        }
      });
      navigator.mediaSession.setActionHandler('previoustrack', () => {
        prevTrack();
      });
      navigator.mediaSession.setActionHandler('nexttrack', () => {
        nextTrack();
      });
      navigator.mediaSession.setActionHandler('seekbackward', (details) => {
        const s = usePlayerStore.getState();
        seek(Math.max(0, s.currentTime - (details.seekOffset || 10)));
      });
      navigator.mediaSession.setActionHandler('seekforward', (details) => {
        const s = usePlayerStore.getState();
        seek(Math.min(s.duration || s.currentTime + 10, s.currentTime + (details.seekOffset || 10)));
      });
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (typeof details.seekTime === 'number') {
          seek(details.seekTime);
        }
      });
    } catch {
      // Ignore unsupported MediaSession actions
    }
  }, [playbackMode, currentTrack?.id, isPlaying, nextTrack, prevTrack, seek]);

  // 8. Gapless Audio Preloader for upcoming tracks
  useEffect(() => {
    const nextEntry = queue[queueIndex + 1];
    if (!nextEntry?.track?.id || playbackMode !== 'music') return;

    const cached = getCachedStream({ videoId: nextEntry.track.id });
    if (cached?.audioUrl && preloadAudioRef.current) {
      if (preloadAudioRef.current.src !== cached.audioUrl) {
        preloadAudioRef.current.src = cached.audioUrl;
        preloadAudioRef.current.preload = 'auto';
      }
    }
  }, [queue, queueIndex, streamAudioUrl, playbackMode]);

  const clearStallTimer = () => {
    if (stallTimerRef.current) {
      window.clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
  };

  // A stream that stays "waiting" this long while the user wants playback is
  // treated like an error (expired URL, refused client, dead connection).
  const STALL_RECOVERY_MS = 12000;

  const handleError = () => {
    clearStallTimer();
    if (playbackMode !== 'music' || isDacActive) return;
    const audio = audioRef.current;
    // Ignore the error the element raises when we clear its src ourselves.
    if (!audio?.src || isSwitchingAudioRef.current) return;
    console.warn('[OurTube Audio] Audio stream error encountered:', audio.error);
    setBuffering(false);

    // If lossless stream failed in HTML5 audio, downgrade to fallback YouTube AAC
    if (fallbackAudioUrl && audio.src !== fallbackAudioUrl) {
      console.warn('[OurTube Audio] Falling back to YouTube stream');
      const code = audio.error?.code;
      downgradeDacToStandardFallback({
        from: 'html',
        reason: code === 4 ? 'format not supported or link expired' : code ? `media error ${code}` : undefined
      });
      return;
    }

    // Otherwise the URL itself is bad (expired after ~6 h, refused mid-track):
    // resolve a fresh one and resume at the same position.
    recoverFromStreamError(`error (code ${audio.error?.code ?? '?'})`);
  };

  // Hide the playback toast after a few seconds.
  useEffect(() => {
    if (!playbackNotice) return;
    const t = window.setTimeout(() => setPlaybackNotice(null), 5000);
    return () => window.clearTimeout(t);
  }, [playbackNotice, setPlaybackNotice]);

  useEffect(() => clearStallTimer, []);

  return (
    <>
      <audio
        ref={audioRef}
        data-ourtube-primary-audio="true"
        // Desktop: every source is the local stream server, which answers
        // CORS, so the visualizers' analyser can read the audio.
        crossOrigin={isTauri ? 'anonymous' : undefined}
        onLoadedMetadata={() => {
          const audio = audioRef.current;
          if (!audio) return;
          if (pendingHtmlSeekRef.current !== null && pendingHtmlSeekRef.current > 0.5) {
            const target = pendingHtmlSeekRef.current;
            pendingHtmlSeekRef.current = null;
            try {
              audio.currentTime = target;
            } catch {}
          }
          if (audio.duration && Number.isFinite(audio.duration)) {
            updatePlaybackProgress(audio.currentTime || 0, audio.duration);
          }
        }}
        onTimeUpdate={() => {
          if (playbackMode === 'music' && audioRef.current && streamAudioUrl && !isDacActive) {
            const cur = audioRef.current.currentTime || 0;
            const dur = audioRef.current.duration || currentTrack?.duration || 0;
            updatePlaybackProgress(cur, dur);

            // Resolve the next song ahead so it starts the moment this one ends.
            if (dur > 30 && dur - cur < 25 && currentTrack) {
              void prepareNextTrack(currentTrack.id, false);
            }

            // Real-time smooth volume crossfade ramp as track approaches end
            // (not with gapless on: albums meant to flow shouldn't fade out).
            const baseTarget = getNormalizedTargetVolume(volume, isMuted);
            if (
              !gapless &&
              crossfadeEnabled &&
              repeatMode !== 'one' &&
              crossfadeDuration > 0 &&
              dur > crossfadeDuration &&
              dur - cur <= crossfadeDuration
            ) {
              const remaining = Math.max(0, dur - cur);
              const ramp = remaining / crossfadeDuration;
              const targetVol = isMuted ? 0 : baseTarget * Math.max(0.08, ramp);
              audioRef.current.volume = Math.max(0, Math.min(1, targetVol));
            } else if (
              !fadeInTimerRef.current &&
              Math.abs(audioRef.current.volume - baseTarget) > 0.02
            ) {
              audioRef.current.volume = baseTarget;
            }
          }
        }}
        onPlay={() => {
          if (
            !isSwitchingAudioRef.current &&
            !isDacActive &&
            playbackMode === 'music' &&
            audioRef.current?.src &&
            !usePlayerStore.getState().isPlaying
          ) {
            usePlayerStore.setState({ isPlaying: true });
          }
        }}
        onPause={() => {
          clearStallTimer();
          const audio = audioRef.current;
          if (
            !isSwitchingAudioRef.current &&
            !isDacActive &&
            playbackMode === 'music' &&
            audio?.src &&
            !audio.ended &&
            usePlayerStore.getState().isPlaying
          ) {
            usePlayerStore.setState({ isPlaying: false });
          }
        }}
        onWaiting={() => {
          if (playbackMode !== 'music' || isDacActive) return;
          setBuffering(true);
          clearStallTimer();
          stallTimerRef.current = window.setTimeout(() => {
            stallTimerRef.current = null;
            const audio = audioRef.current;
            if (
              audio?.src &&
              usePlayerStore.getState().isPlaying &&
              usePlayerStore.getState().playbackMode === 'music' &&
              !isDacActiveRef.current
            ) {
              recoverFromStreamError(`stalled for ${STALL_RECOVERY_MS / 1000}s`);
            }
          }, STALL_RECOVERY_MS);
        }}
        onPlaying={() => {
          clearStallTimer();
          if (playbackMode === 'music' && !isDacActive) {
            setBuffering(false);
            markStreamHealthy();
            if (isTauri && audioRef.current) attachAudioElement(audioRef.current);
          }
        }}
        onCanPlay={() => {
          if (playbackMode === 'music' && !isDacActive) setBuffering(false);
        }}
        onEnded={() => {
          clearStallTimer();
          handleEndedRef.current();
        }}
        onError={handleError}
        preload="auto"
        style={{ display: 'none' }}
      />

      {/* Seamless gapless audio buffer element for upcoming queue tracks */}
      <audio ref={preloadAudioRef} preload="auto" muted style={{ display: 'none' }} />

      {playbackNotice && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: 'fixed',
            left: '50%',
            bottom: 112,
            transform: 'translateX(-50%)',
            zIndex: 9999,
            maxWidth: 'min(560px, calc(100vw - 32px))',
            padding: '14px 20px',
            borderRadius: 16,
            background: 'var(--md-sys-color-on-surface)',
            color: 'var(--md-sys-color-surface)',
            font: '500 14px/20px var(--md-sys-typescale-body-font, inherit)',
            boxShadow: '0 6px 20px rgba(0,0,0,0.28)'
          }}
        >
          {playbackNotice}
        </div>
      )}
    </>
  );
};
