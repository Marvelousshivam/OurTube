/**
 * The 10-band equalizer, shared by both engines.
 *
 * Settings are kept per output device (headphones and speakers rarely want the
 * same curve). The native engine gets them through `dsp_set_eq` (src-tauri
 * dsp.rs); the <audio> path runs the same bands as Web Audio BiquadFilters,
 * which exist only in the desktop app (on the web the stream can't be
 * processed: browsers block it for other sites' audio).
 */
export const EQ_BANDS_HZ = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const EQ_LABELS = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];
export const EQ_MAX_DB = 12;
const PEAK_Q = 1.41;

export type EqGains = [number, number, number, number, number, number, number, number, number, number];

export interface EqProfile {
  enabled: boolean;
  /** Preset id, or 'custom' once a band is moved by hand. */
  preset: string;
  gains: EqGains;
}

export interface EqPreset {
  id: string;
  name: string;
  gains: EqGains;
}

export const EQ_PRESETS: EqPreset[] = [
  { id: 'flat', name: 'Flat', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: 'bass', name: 'Bass boost', gains: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0] },
  { id: 'treble', name: 'Treble boost', gains: [0, 0, 0, 0, 0, 1, 2, 4, 5, 6] },
  { id: 'vocal', name: 'Vocal', gains: [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1] },
  { id: 'v-shape', name: 'V-shape', gains: [5, 4, 2, 0, -2, -2, 0, 2, 4, 5] },
  { id: 'acoustic', name: 'Acoustic', gains: [3, 3, 2, 1, 1, 1, 2, 3, 2, 1] },
  { id: 'electronic', name: 'Electronic', gains: [4, 4, 1, 0, -2, 1, 0, 1, 4, 5] },
  { id: 'night', name: 'Late night', gains: [-3, -2, -1, 0, 1, 2, 2, 1, -1, -3] },
  { id: 'headphones', name: 'Headphone warmth', gains: [3, 2, 1, 0, 0, 0, -1, -2, -1, 0] }
];

export const FLAT_PROFILE: EqProfile = { enabled: false, preset: 'flat', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

/** Headroom so boosts don't clip: the highest boost, taken off up front. */
export function autoPreampDb(gains: readonly number[]): number {
  const peak = Math.max(0, ...gains);
  return peak > 0 ? -Math.round(peak * 0.9 * 10) / 10 : 0;
}

export function isActive(profile: EqProfile): boolean {
  return profile.enabled && profile.gains.some((g) => Math.abs(g) > 0.01);
}

export function sanitizeProfile(input: unknown): EqProfile {
  const raw = (input ?? {}) as Partial<EqProfile>;
  const gains = Array.isArray(raw.gains) && raw.gains.length === 10
    ? (raw.gains.map((g) => (Number.isFinite(g) ? Math.max(-EQ_MAX_DB, Math.min(EQ_MAX_DB, Number(g))) : 0)) as EqGains)
    : ([...FLAT_PROFILE.gains] as EqGains);
  return {
    enabled: raw.enabled === true,
    preset: typeof raw.preset === 'string' ? raw.preset : 'custom',
    gains
  };
}

/** The key profiles are stored under for a device (null = Windows default). */
export const deviceKey = (deviceId: string | null) => deviceId || 'default';

// ---- Web Audio chain for the <audio> path ------------------------------------

export interface EqChain {
  input: AudioNode;
  output: AudioNode;
  update: (profile: EqProfile) => void;
}

/** Preamp then ten filters: a low shelf, eight peaks and a high shelf. */
export function createEqChain(ctx: AudioContext, profile: EqProfile): EqChain {
  const preamp = ctx.createGain();
  const filters = EQ_BANDS_HZ.map((hz, i) => {
    const f = ctx.createBiquadFilter();
    f.type = i === 0 ? 'lowshelf' : i === EQ_BANDS_HZ.length - 1 ? 'highshelf' : 'peaking';
    f.frequency.value = Math.min(hz, ctx.sampleRate * 0.45);
    if (f.type === 'peaking') f.Q.value = PEAK_Q;
    return f;
  });
  preamp.connect(filters[0]);
  for (let i = 0; i < filters.length - 1; i++) filters[i].connect(filters[i + 1]);

  const update = (p: EqProfile) => {
    const on = isActive(p);
    const now = ctx.currentTime;
    // Short ramps so dragging a slider doesn't click.
    preamp.gain.setTargetAtTime(on ? Math.pow(10, autoPreampDb(p.gains) / 20) : 1, now, 0.02);
    filters.forEach((f, i) => f.gain.setTargetAtTime(on ? p.gains[i] : 0, now, 0.02));
  };
  update(profile);
  return { input: preamp, output: filters[filters.length - 1], update };
}
