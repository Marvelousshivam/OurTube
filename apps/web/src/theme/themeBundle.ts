/**
 * A theme is a bundle of choices, not just a colour scheme: where the colours
 * come from, how strong the contrast is, the shape of corners, the fonts, how
 * motion feels, and what the surfaces look like. Switching themes changes how
 * the app feels.
 *
 * `themeEngine.ts` applies a bundle to the page. Bundles are stored in
 * localStorage and can be exported and imported as small JSON files.
 */
import type { PaletteStyle } from './ColorPalettes';

export type ColorSource = 'artwork' | 'seed' | 'accent';
export type ContrastLevel = 'standard' | 'medium' | 'high';
export type ShapeFamily = 'round' | 'squircle' | 'cut' | 'scoop';
export type TypePairing = 'expressive' | 'clean' | 'editorial' | 'condensed' | 'retro';
export type MotionPersonality = 'playful' | 'calm' | 'snappy' | 'reduced';
export type SurfaceTreatment = 'tonal' | 'frosted' | 'grain' | 'mesh' | 'brushed';
export type IconStyle = 'outlined' | 'filled';
export type WindowMaterial = 'none' | 'mica' | 'acrylic';
export type ThemeModeChoice = 'system' | 'light' | 'dark' | 'amoled';

export interface ThemeBundle {
  /** Preset this bundle started from ('custom' once edited). */
  presetId: string;
  name: string;
  colorSource: ColorSource;
  /** Seed colour for `seed`, and the fallback for the other sources. */
  seed: string;
  scheme: PaletteStyle;
  contrast: ContrastLevel;
  shape: ShapeFamily;
  type: TypePairing;
  motion: MotionPersonality;
  surface: SurfaceTreatment;
  icons: IconStyle;
  /** Icon stroke weight (Material Symbols wght axis, 200-700). */
  iconWeight: number;
  /** Accent-coloured glow on controls (Neon Night). */
  glow: boolean;
  /** Heavier body text (High Contrast). */
  heavyText: boolean;
  /** Windows 11 backdrop behind the window; only used with the frosted surface. */
  windowMaterial: WindowMaterial;
}

export interface ThemePreset {
  id: string;
  name: string;
  description: string;
  /** Light/dark mode the preset switches to when picked; omitted = keep the user's. */
  mode?: ThemeModeChoice;
  bundle: Omit<ThemeBundle, 'presetId' | 'name'>;
}

export const DEFAULT_SEED = '#2F6BFF';

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'material-you',
    name: 'Material You Expressive',
    description: 'Colours from the artwork, playful springs, the full M3 Expressive look.',
    bundle: {
      colorSource: 'artwork',
      seed: DEFAULT_SEED,
      scheme: 'EXPRESSIVE',
      contrast: 'standard',
      shape: 'round',
      type: 'expressive',
      motion: 'playful',
      surface: 'tonal',
      icons: 'outlined',
      iconWeight: 400,
      glow: false,
      heavyText: false,
      windowMaterial: 'none'
    }
  },
  {
    id: 'calm',
    name: 'Calm',
    description: 'Soft low-chroma artwork colours, rounded type, nothing bounces.',
    bundle: {
      colorSource: 'artwork',
      seed: '#7E9AAE',
      scheme: 'NEUTRAL',
      contrast: 'standard',
      shape: 'round',
      type: 'clean',
      motion: 'calm',
      surface: 'tonal',
      icons: 'outlined',
      iconWeight: 300,
      glow: false,
      heavyText: false,
      windowMaterial: 'none'
    }
  },
  {
    id: 'neon-night',
    name: 'Neon Night',
    description: 'Pure black, vibrant glowing accents, cut corners and condensed type.',
    mode: 'amoled',
    bundle: {
      colorSource: 'artwork',
      seed: '#FF2D95',
      scheme: 'VIBRANT',
      contrast: 'standard',
      shape: 'cut',
      type: 'condensed',
      motion: 'snappy',
      surface: 'tonal',
      icons: 'filled',
      iconWeight: 500,
      glow: true,
      heavyText: false,
      windowMaterial: 'none'
    }
  },
  {
    id: 'paper',
    name: 'Paper',
    description: 'Light warm neutrals, serif headings and a fine paper grain.',
    mode: 'light',
    bundle: {
      colorSource: 'seed',
      seed: '#C2A386',
      scheme: 'NEUTRAL',
      contrast: 'standard',
      shape: 'squircle',
      type: 'editorial',
      motion: 'calm',
      surface: 'grain',
      icons: 'outlined',
      iconWeight: 300,
      glow: false,
      heavyText: false,
      windowMaterial: 'none'
    }
  },
  {
    id: 'retro-hifi',
    name: 'Retro Hi-Fi',
    description: 'Warm amber and brown, brushed metal, monospaced numbers.',
    mode: 'dark',
    bundle: {
      colorSource: 'seed',
      seed: '#B8742A',
      scheme: 'TONAL_SPOT',
      contrast: 'medium',
      shape: 'squircle',
      type: 'retro',
      motion: 'playful',
      surface: 'brushed',
      icons: 'filled',
      iconWeight: 500,
      glow: false,
      heavyText: false,
      windowMaterial: 'none'
    }
  },
  {
    id: 'glass',
    name: 'Glass',
    description: 'Your Windows accent colour on frosted surfaces, with Mica behind the window.',
    bundle: {
      colorSource: 'accent',
      seed: '#0078D4',
      scheme: 'TONAL_SPOT',
      contrast: 'standard',
      shape: 'round',
      type: 'clean',
      motion: 'calm',
      surface: 'frosted',
      icons: 'outlined',
      iconWeight: 400,
      glow: false,
      heavyText: false,
      windowMaterial: 'mica'
    }
  },
  {
    id: 'high-contrast',
    name: 'High Contrast',
    description: 'Highest contrast level, neutral text, heavier weights, quick and still motion.',
    bundle: {
      colorSource: 'artwork',
      seed: '#64748B',
      scheme: 'NEUTRAL',
      contrast: 'high',
      shape: 'round',
      type: 'clean',
      motion: 'reduced',
      surface: 'tonal',
      icons: 'filled',
      iconWeight: 600,
      glow: false,
      heavyText: true,
      windowMaterial: 'none'
    }
  }
];

export function presetById(id: string): ThemePreset | undefined {
  return THEME_PRESETS.find((p) => p.id === id);
}

export function bundleFromPreset(preset: ThemePreset): ThemeBundle {
  return { presetId: preset.id, name: preset.name, ...preset.bundle };
}

const STORAGE_KEY = 'ourtube_theme_bundle_v1';

const ONE_OF = {
  colorSource: ['artwork', 'seed', 'accent'],
  scheme: ['TONAL_SPOT', 'EXPRESSIVE', 'VIBRANT', 'FRUIT_SALAD', 'MONOCHROME', 'NEUTRAL', 'CONTENT'],
  contrast: ['standard', 'medium', 'high'],
  shape: ['round', 'squircle', 'cut', 'scoop'],
  type: ['expressive', 'clean', 'editorial', 'condensed', 'retro'],
  motion: ['playful', 'calm', 'snappy', 'reduced'],
  surface: ['tonal', 'frosted', 'grain', 'mesh', 'brushed'],
  icons: ['outlined', 'filled'],
  windowMaterial: ['none', 'mica', 'acrylic']
} as const;

/**
 * Builds a valid bundle from untrusted input (storage or an imported file):
 * unknown keys are dropped, and any missing or invalid field falls back to
 * `base`.
 */
export function sanitizeBundle(input: unknown, base: ThemeBundle): ThemeBundle {
  const out: ThemeBundle = { ...base };
  if (!input || typeof input !== 'object') return out;
  const raw = input as Record<string, unknown>;
  for (const [key, allowed] of Object.entries(ONE_OF)) {
    const v = raw[key];
    if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) {
      (out as unknown as Record<string, unknown>)[key] = v;
    }
  }
  if (typeof raw.seed === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.seed)) out.seed = raw.seed;
  if (typeof raw.iconWeight === 'number' && raw.iconWeight >= 100 && raw.iconWeight <= 700) {
    out.iconWeight = Math.round(raw.iconWeight / 100) * 100;
  }
  if (typeof raw.glow === 'boolean') out.glow = raw.glow;
  if (typeof raw.heavyText === 'boolean') out.heavyText = raw.heavyText;
  if (typeof raw.name === 'string' && raw.name.trim()) out.name = raw.name.trim().slice(0, 60);
  if (typeof raw.presetId === 'string' && raw.presetId.length <= 40) out.presetId = raw.presetId;
  return out;
}

/**
 * The stored bundle. With nothing stored yet, the default preset is used, but
 * the scheme the user had already picked in the old Palette Studio is kept so
 * the app doesn't change colour on update.
 */
export function loadStoredBundle(): ThemeBundle {
  const base = bundleFromPreset(THEME_PRESETS[0]);
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return sanitizeBundle(JSON.parse(raw), base);
    const legacyScheme = localStorage.getItem('koda_palette_style');
    if (legacyScheme && (ONE_OF.scheme as readonly string[]).includes(legacyScheme)) {
      base.scheme = legacyScheme as PaletteStyle;
    }
  } catch {
    /* storage unavailable: use the default */
  }
  return base;
}

export function storeBundle(bundle: ThemeBundle): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bundle));
  } catch {
    /* ignore */
  }
}

/** The JSON a theme is shared as. */
export function exportBundle(bundle: ThemeBundle): string {
  return JSON.stringify({ format: 'ourtube-theme', version: 1, theme: bundle }, null, 2);
}

/** Reads an exported theme file. Throws with a readable message when it isn't one. */
export function importBundle(text: string, base: ThemeBundle): ThemeBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("That file isn't valid JSON.");
  }
  const doc = parsed as { format?: unknown; theme?: unknown };
  if (!doc || doc.format !== 'ourtube-theme' || typeof doc.theme !== 'object') {
    throw new Error("That file isn't an OurTube theme.");
  }
  const bundle = sanitizeBundle(doc.theme, base);
  return { ...bundle, presetId: 'custom' };
}
