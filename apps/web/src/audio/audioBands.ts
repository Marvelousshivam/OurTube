/**
 * Live audio bands for the visualizers.
 *
 * Two sources, same scale (32 log-spaced bands, 40 Hz - 16 kHz, 0..1):
 * - the normal <audio> element, through a Web Audio AnalyserNode (desktop
 *   only: there every stream comes from the local stream server, which
 *   answers CORS, so the analyser can read it);
 * - the native DAC engine, which sends `dac-bands` events from Rust
 *   (src-tauri/src/spectrum.rs) because it bypasses the webview's audio.
 *
 * Visualizers call `readBands()` each frame. When it returns false (web
 * build, paused, nothing playing) they keep their procedural animation.
 */
import { listen } from '@tauri-apps/api/event';
import { isDesktopApp } from '../api/desktop';
import { isDesktopStreamUrl } from '../api/streamResolver';
import { createEqChain, type EqChain } from './eq';
import { currentEqProfile, useSettingsStore } from '../store/settingsStore';

export const BAND_COUNT = 32;
const MIN_HZ = 40;
const MAX_HZ = 16000;
const MIN_DB = -85;
const MAX_DB = -20;
/** Data older than this counts as "no live audio". */
const STALE_MS = 400;
/** Fast rise, slower fall: reads as motion without flicker. */
const ATTACK = 0.65;
const RELEASE = 0.18;

const bands = new Float32Array(BAND_COUNT);
let level = 0;
let lastUpdate = 0;

function absorb(next: ArrayLike<number>, nextLevel: number): void {
  for (let i = 0; i < BAND_COUNT; i++) {
    const v = next[i] ?? 0;
    bands[i] += (v - bands[i]) * (v > bands[i] ? ATTACK : RELEASE);
  }
  level += (nextLevel - level) * (nextLevel > level ? ATTACK : RELEASE);
  lastUpdate = performance.now();
}

/** True while fresh audio data is arriving. */
export function hasLiveAudio(): boolean {
  return performance.now() - lastUpdate < STALE_MS;
}

/** Overall loudness 0..1, or null when there is no live audio. */
export function liveLevel(): number | null {
  return hasLiveAudio() ? level : null;
}

/**
 * Resamples the live bands into `out` (any length). Returns false, leaving
 * `out` untouched, when there is no live audio.
 */
export function readBands(out: Float32Array | number[]): boolean {
  if (!hasLiveAudio()) return false;
  const n = out.length;
  for (let i = 0; i < n; i++) {
    const pos = n === 1 ? 0 : (i / (n - 1)) * (BAND_COUNT - 1);
    const a = Math.floor(pos);
    const b = Math.min(BAND_COUNT - 1, a + 1);
    const t = pos - a;
    out[i] = bands[a] * (1 - t) + bands[b] * t;
  }
  return true;
}

// ---- DAC engine (Rust) ---------------------------------------------------------

let dacListening = false;
function listenForDacBands(): void {
  if (dacListening || !isDesktopApp()) return;
  dacListening = true;
  listen<{ sessionId: number; bands: number[]; level: number }>('dac-bands', (e) => {
    absorb(e.payload.bands, e.payload.level);
  }).catch(() => {
    dacListening = false;
  });
}

// ---- <audio> element (Web Audio) ---------------------------------------------

let ctx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let attached: HTMLMediaElement | null = null;
let eqChain: EqChain | null = null;
let freq: Float32Array | null = null;
let time: Float32Array | null = null;
let bandRanges: Array<[number, number, number]> = [];
let pollId = 0;

function buildBandRanges(sampleRate: number, fftSize: number): void {
  const binHz = sampleRate / fftSize;
  const nyquist = fftSize / 2;
  const ratio = Math.log(MAX_HZ / MIN_HZ);
  bandRanges = [];
  for (let b = 0; b < BAND_COUNT; b++) {
    const loHz = MIN_HZ * Math.exp((ratio * b) / BAND_COUNT);
    const hiHz = MIN_HZ * Math.exp((ratio * (b + 1)) / BAND_COUNT);
    // Same rule as spectrum.rs: bins centred in the band, else the band's
    // centre frequency between the two nearest bins.
    const lo = Math.max(1, Math.ceil(loHz / binHz));
    const hi = Math.min(nyquist, Math.ceil(hiHz / binHz));
    const centre = Math.sqrt(loHz * hiHz) / binHz;
    bandRanges.push([lo, hi, centre]);
  }
}

const toUnit = (db: number) => Math.min(1, Math.max(0, (db - MIN_DB) / (MAX_DB - MIN_DB)));

function poll(): void {
  pollId = 0;
  if (!analyser || !freq || !time || !attached || attached.paused) return;
  analyser.getFloatFrequencyData(freq as Float32Array<ArrayBuffer>);
  analyser.getFloatTimeDomainData(time as Float32Array<ArrayBuffer>);
  const next = new Array<number>(BAND_COUNT);
  for (let b = 0; b < BAND_COUNT; b++) {
    const [lo, hi, centre] = bandRanges[b];
    let peakDb = -Infinity;
    if (lo < hi) {
      for (let k = lo; k < hi; k++) peakDb = Math.max(peakDb, freq[k]);
    } else {
      const k0 = Math.min(freq.length - 2, Math.max(1, Math.floor(centre)));
      const f = Math.min(1, Math.max(0, centre - k0));
      peakDb = freq[k0] * (1 - f) + freq[k0 + 1] * f;
    }
    next[b] = toUnit(peakDb);
  }
  let sumSq = 0;
  for (let i = 0; i < time.length; i++) sumSq += time[i] * time[i];
  const rmsDb = 20 * Math.log10(Math.sqrt(sumSq / time.length) + 1e-12) - 12;
  absorb(next, toUnit(rmsDb));
  pollId = window.setTimeout(poll, 33); // ~30 Hz is plenty for visuals
}

function startPolling(): void {
  if (!pollId) pollId = window.setTimeout(poll, 0);
}

/**
 * Routes the player's <audio> element through an analyser. Desktop only, and
 * only once the element is loading from the local stream server: after
 * `createMediaElementSource` every later source must be CORS-readable or it
 * would play silence, and on desktop every source is (see toDesktopStreamUrl).
 */
export function attachAudioElement(el: HTMLAudioElement): void {
  listenForDacBands();
  if (!isDesktopApp() || attached === el) {
    if (attached === el) {
      ctx?.resume().catch(() => {});
      startPolling();
    }
    return;
  }
  if (!isDesktopStreamUrl(el.currentSrc || el.src) || el.crossOrigin !== 'anonymous') return;
  // An AudioContext started without a user gesture may stay suspended, and a
  // routed element would then play silence. Wait until the user has clicked
  // or pressed a key in the app (the next play after that attaches).
  const activation = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } })
    .userActivation;
  if (activation && !activation.hasBeenActive) return;
  try {
    // 'playback' asks for bigger buffers: the default is tuned for games and
    // crackles when the PC is busy.
    ctx = new AudioContext({ latencyHint: 'playback' });
    const source = ctx.createMediaElementSource(el);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.55;
    analyser.minDecibels = MIN_DB;
    analyser.maxDecibels = MAX_DB;
    // source → equalizer → analyser → speakers (the analyser hears what you hear).
    const chain = createEqChain(ctx, currentEqProfile());
    source.connect(chain.input);
    chain.output.connect(analyser);
    analyser.connect(ctx.destination);
    eqChain = chain;
    useSettingsStore.subscribe((state, prev) => {
      if (state.eqProfiles !== prev.eqProfiles || state.outputDeviceId !== prev.outputDeviceId) {
        eqChain?.update(currentEqProfile(state));
      }
    });
    freq = new Float32Array(analyser.frequencyBinCount);
    time = new Float32Array(analyser.fftSize);
    buildBandRanges(ctx.sampleRate, analyser.fftSize);
    attached = el;
    el.addEventListener('play', () => {
      ctx?.resume().catch(() => {});
      startPolling();
    });
    ctx.resume().catch(() => {});
    startPolling();
  } catch (err) {
    // Without the analyser the element still plays normally on its own.
    console.warn('[OurTube] Audio analyser unavailable:', err);
  }
}

/** Starts listening for the DAC engine's bands (safe to call repeatedly). */
export function startAudioBands(): void {
  listenForDacBands();
}

/** True once the <audio> element runs through the Web Audio graph (and so the equalizer). */
export function webAudioEqReady(): boolean {
  return eqChain !== null;
}
