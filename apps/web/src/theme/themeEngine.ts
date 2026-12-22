/**
 * Applies a theme bundle (themeBundle.ts) to the page.
 *
 * Colours: one seed colour (from the artwork, a fixed seed or the Windows
 * accent colour) goes through material-color-utilities with the bundle's
 * scheme variant and contrast level. Results are cached per seed, so a song
 * played again doesn't recompute or flash. Colour changes animate through
 * registered CSS custom properties (see tokens.css).
 *
 * Everything else (shape, type, motion, surface, icons) is set as attributes
 * and custom properties on <html>, which tokens.css turns into styles.
 */
import {
  argbFromHex,
  DynamicScheme,
  Hct,
  hexFromArgb,
  MaterialDynamicColors,
  SchemeContent,
  SchemeExpressive,
  SchemeFruitSalad,
  SchemeMonochrome,
  SchemeNeutral,
  SchemeTonalSpot,
  SchemeVibrant,
  sourceColorFromImage
} from '@material/material-color-utilities';
import { invoke } from '@tauri-apps/api/core';
import { isDesktopApp } from '../api/desktop';
import { sizedArtwork } from '../api/artworkService';
import type { PaletteStyle } from './ColorPalettes';
import { M3_SPRINGS, setMotionPersonality, springToLinear, springDurationMs, springFor, type SpringToken } from './motion';
import type { ThemeBundle, ThemeModeChoice, TypePairing } from './themeBundle';

const CONTRAST_LEVEL = { standard: 0, medium: 0.5, high: 1 } as const;

interface EngineState {
  bundle: ThemeBundle | null;
  mode: ThemeModeChoice;
  /** Seed from the current artwork, when the source is the artwork. */
  artworkSeed: number | null;
  /** Windows accent colour, once read. */
  accent: string | null;
}

const state: EngineState = { bundle: null, mode: 'dark', artworkSeed: null, accent: null };

const tokenCache = new Map<string, Record<string, string>>();
const imageSeedCache = new Map<string, number>();
const CACHE_LIMIT = 80;

function remember<K, V>(map: Map<K, V>, key: K, value: V) {
  if (map.size >= CACHE_LIMIT) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

export function isDarkMode(mode: ThemeModeChoice = state.mode): boolean {
  if (mode === 'dark' || mode === 'amoled') return true;
  if (mode === 'light') return false;
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function makeScheme(seed: number, style: PaletteStyle, dark: boolean, contrast: number): DynamicScheme {
  const hct = Hct.fromInt(seed);
  // A near-grey seed (the Black and White palettes) only works as monochrome.
  if (style === 'MONOCHROME' || hct.chroma < 6) return new SchemeMonochrome(hct, dark, contrast);
  switch (style) {
    case 'EXPRESSIVE':
      return new SchemeExpressive(hct, dark, contrast);
    case 'VIBRANT':
      return new SchemeVibrant(hct, dark, contrast);
    case 'FRUIT_SALAD':
      return new SchemeFruitSalad(hct, dark, contrast);
    case 'NEUTRAL':
      return new SchemeNeutral(hct, dark, contrast);
    case 'CONTENT':
      return new SchemeContent(hct, dark, contrast);
    case 'TONAL_SPOT':
    default:
      return new SchemeTonalSpot(hct, dark, contrast);
  }
}

const ROLES: [string, (s: DynamicScheme) => number][] = [
  ['primary', (s) => MaterialDynamicColors.primary.getArgb(s)],
  ['on-primary', (s) => MaterialDynamicColors.onPrimary.getArgb(s)],
  ['primary-container', (s) => MaterialDynamicColors.primaryContainer.getArgb(s)],
  ['on-primary-container', (s) => MaterialDynamicColors.onPrimaryContainer.getArgb(s)],
  ['secondary', (s) => MaterialDynamicColors.secondary.getArgb(s)],
  ['on-secondary', (s) => MaterialDynamicColors.onSecondary.getArgb(s)],
  ['secondary-container', (s) => MaterialDynamicColors.secondaryContainer.getArgb(s)],
  ['on-secondary-container', (s) => MaterialDynamicColors.onSecondaryContainer.getArgb(s)],
  ['tertiary', (s) => MaterialDynamicColors.tertiary.getArgb(s)],
  ['on-tertiary', (s) => MaterialDynamicColors.onTertiary.getArgb(s)],
  ['tertiary-container', (s) => MaterialDynamicColors.tertiaryContainer.getArgb(s)],
  ['on-tertiary-container', (s) => MaterialDynamicColors.onTertiaryContainer.getArgb(s)],
  ['error', (s) => MaterialDynamicColors.error.getArgb(s)],
  ['on-error', (s) => MaterialDynamicColors.onError.getArgb(s)],
  ['surface', (s) => MaterialDynamicColors.surface.getArgb(s)],
  ['on-surface', (s) => MaterialDynamicColors.onSurface.getArgb(s)],
  ['surface-variant', (s) => MaterialDynamicColors.surfaceVariant.getArgb(s)],
  ['on-surface-variant', (s) => MaterialDynamicColors.onSurfaceVariant.getArgb(s)],
  ['surface-dim', (s) => MaterialDynamicColors.surfaceDim.getArgb(s)],
  ['surface-bright', (s) => MaterialDynamicColors.surfaceBright.getArgb(s)],
  ['surface-container-lowest', (s) => MaterialDynamicColors.surfaceContainerLowest.getArgb(s)],
  ['surface-container-low', (s) => MaterialDynamicColors.surfaceContainerLow.getArgb(s)],
  ['surface-container', (s) => MaterialDynamicColors.surfaceContainer.getArgb(s)],
  ['surface-container-high', (s) => MaterialDynamicColors.surfaceContainerHigh.getArgb(s)],
  ['surface-container-highest', (s) => MaterialDynamicColors.surfaceContainerHighest.getArgb(s)],
  ['outline', (s) => MaterialDynamicColors.outline.getArgb(s)],
  ['outline-variant', (s) => MaterialDynamicColors.outlineVariant.getArgb(s)],
  ['background', (s) => MaterialDynamicColors.background.getArgb(s)],
  ['on-background', (s) => MaterialDynamicColors.onBackground.getArgb(s)],
  ['inverse-surface', (s) => MaterialDynamicColors.inverseSurface.getArgb(s)],
  ['inverse-on-surface', (s) => MaterialDynamicColors.inverseOnSurface.getArgb(s)],
  ['inverse-primary', (s) => MaterialDynamicColors.inversePrimary.getArgb(s)]
];

/** The scheme's colour roles as `--md-sys-color-*` values (cached per seed). */
export function schemeTokens(
  seed: number,
  style: PaletteStyle,
  dark: boolean,
  contrast: keyof typeof CONTRAST_LEVEL = 'standard'
): Record<string, string> {
  const key = `${seed}|${style}|${dark ? 1 : 0}|${contrast}`;
  const hit = tokenCache.get(key);
  if (hit) return hit;
  const scheme = makeScheme(seed, style, dark, CONTRAST_LEVEL[contrast]);
  const tokens: Record<string, string> = {};
  for (const [role, get] of ROLES) tokens[`--md-sys-color-${role}`] = hexFromArgb(get(scheme));
  tokens['--md-sys-elevation-shadow'] = dark ? 'rgba(0, 0, 0, 0.45)' : 'rgba(0, 0, 0, 0.08)';
  remember(tokenCache, key, tokens);
  return tokens;
}

const AMOLED: Record<string, string> = {
  '--md-sys-color-background': '#000000',
  '--md-sys-color-surface': '#000000',
  '--md-sys-color-surface-dim': '#000000',
  '--md-sys-color-surface-container-lowest': '#000000',
  '--md-sys-color-surface-container-low': '#080808',
  '--md-sys-color-surface-container': '#101010',
  '--md-sys-color-surface-container-high': '#181818',
  '--md-sys-color-surface-container-highest': '#202020'
};

function withAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255} / ${alpha})`;
}

/** Frosted surfaces let the background (and Mica, on Windows) show through. */
function frost(tokens: Record<string, string>, behindWindow: boolean): Record<string, string> {
  const out = { ...tokens };
  const glass: [string, number][] = [
    ['surface-container-lowest', 0.55],
    ['surface-container-low', 0.62],
    ['surface-container', 0.68],
    ['surface-container-high', 0.76],
    ['surface-container-highest', 0.82],
    ['surface', behindWindow ? 0.5 : 0.85],
    ['background', behindWindow ? 0.42 : 1]
  ];
  for (const [role, alpha] of glass) {
    const name = `--md-sys-color-${role}`;
    const value = out[name];
    if (value && value.startsWith('#')) out[name] = withAlpha(value, alpha);
  }
  return out;
}

function resolveSeed(bundle: ThemeBundle): number {
  if (bundle.colorSource === 'artwork' && state.artworkSeed !== null) return state.artworkSeed;
  if (bundle.colorSource === 'accent' && state.accent) return argbFromHex(state.accent);
  return argbFromHex(bundle.seed);
}

let materialActive = false;
let lastTokens: Record<string, string> = {};

/**
 * The colours the theme is heading to, fully opaque (the page itself may be
 * mid-fade or see-through). For other windows, such as the mini player.
 */
export function currentThemeTokens(): Record<string, string> {
  return lastTokens;
}

function wantsWindowMaterial(bundle: ThemeBundle): boolean {
  return isDesktopApp() && bundle.surface === 'frosted' && bundle.windowMaterial !== 'none' && windowsMaterialSupported;
}

function applyColors(): void {
  const bundle = state.bundle;
  if (!bundle || typeof document === 'undefined') return;
  const dark = isDarkMode();
  let tokens = schemeTokens(resolveSeed(bundle), bundle.scheme, dark, bundle.contrast);
  if (state.mode === 'amoled') tokens = { ...tokens, ...AMOLED };
  lastTokens = tokens;
  if (bundle.surface === 'frosted') tokens = frost(tokens, materialActive);
  const root = document.documentElement;
  for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
  root.setAttribute('data-theme', dark ? 'dark' : 'light');
  root.classList.remove('ot-boot-light'); // index.html's first-frame colour; the tokens take over now
  root.classList.toggle('dark-mode', dark);
  root.classList.toggle('light-mode', !dark);
  root.classList.toggle('amoled-mode', state.mode === 'amoled');
}

const FONTS: Record<TypePairing, { body: string; display: string; stretch: string; weight: number }> = {
  expressive: {
    body: "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif",
    display: "'Roboto Flex', 'Plus Jakarta Sans', system-ui, sans-serif",
    stretch: '100%',
    weight: 800
  },
  clean: {
    body: "'Figtree', system-ui, -apple-system, sans-serif",
    display: "'Figtree', system-ui, -apple-system, sans-serif",
    stretch: '100%',
    weight: 700
  },
  editorial: {
    body: "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif",
    display: "'Playfair Display', Georgia, serif",
    stretch: '100%',
    weight: 800
  },
  condensed: {
    body: "'Roboto Flex', system-ui, -apple-system, sans-serif",
    display: "'Roboto Flex', system-ui, sans-serif",
    stretch: '75%',
    weight: 800
  },
  retro: {
    body: "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif",
    display: "'Roboto Flex', system-ui, sans-serif",
    stretch: '112%',
    weight: 700
  }
};

const SPRING_TOKENS: SpringToken[] = [
  'spatial-fast',
  'spatial-default',
  'spatial-slow',
  'effects-fast',
  'effects-default',
  'effects-slow'
];

const supportsLinear =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('transition-timing-function', 'linear(0, 1)');

function applyLook(bundle: ThemeBundle): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.shape = bundle.shape;
  root.dataset.surface = bundle.surface;
  root.dataset.type = bundle.type;
  root.dataset.icons = bundle.icons;
  root.dataset.glow = String(bundle.glow);
  root.dataset.heavyText = String(bundle.heavyText);
  root.dataset.motion = bundle.motion;
  root.dataset.windowMaterial = materialActive ? bundle.windowMaterial : 'none';

  const font = FONTS[bundle.type];
  root.style.setProperty('--font-sans', font.body);
  root.style.setProperty('--font-display', font.display);
  root.style.setProperty('--font-display-stretch', font.stretch);
  root.style.setProperty('--font-display-weight', String(font.weight));
  root.style.setProperty('--md-sys-typescale-display-font', font.display);
  root.style.setProperty('--icon-wght', String(bundle.iconWeight));

  setMotionPersonality(bundle.motion);
  if (supportsLinear) {
    for (const token of SPRING_TOKENS) {
      // Sampled over the standard spring's length: most transitions in the app
      // name a fixed duration, so a stiffer or calmer spring has to show in
      // the curve itself.
      const windowMs = springDurationMs(M3_SPRINGS[token]);
      root.style.setProperty(`--m3-spring-${token}`, springToLinear(springFor(token), 40, windowMs));
      root.style.setProperty(`--m3-spring-${token}-duration`, `${windowMs}ms`);
    }
  }
}

// ---------------------------------------------------------------------------
// Windows: accent colour and Mica / Acrylic behind the window.

let windowsMaterialSupported = false;
let platformChecked = false;

async function checkPlatform(): Promise<void> {
  if (platformChecked || !isDesktopApp()) return;
  platformChecked = true;
  try {
    // Windows 11 reports platformVersion 13 or later; Mica needs Windows 11.
    const uaData = (navigator as Navigator & {
      userAgentData?: { getHighEntropyValues(h: string[]): Promise<{ platformVersion?: string }> };
    }).userAgentData;
    const values = await uaData?.getHighEntropyValues(['platformVersion']);
    windowsMaterialSupported = parseInt(values?.platformVersion?.split('.')[0] ?? '0', 10) >= 13;
  } catch {
    windowsMaterialSupported = false;
  }
}

export function windowMaterialAvailable(): boolean {
  return windowsMaterialSupported;
}

async function refreshAccent(): Promise<boolean> {
  if (!isDesktopApp()) return false;
  try {
    const hex = await invoke<string | null>('system_accent_color');
    if (hex && /^#[0-9a-fA-F]{6}$/.test(hex) && hex !== state.accent) {
      state.accent = hex;
      return true;
    }
  } catch {
    /* older desktop build without the command */
  }
  return false;
}

export function accentAvailable(): boolean {
  return isDesktopApp();
}

async function syncWindowMaterial(bundle: ThemeBundle): Promise<void> {
  if (!isDesktopApp()) return;
  const want = wantsWindowMaterial(bundle) ? bundle.windowMaterial : 'none';
  if (want === 'none' && !materialActive) return;
  try {
    const active = await invoke<boolean>('set_window_material', { material: want });
    if (active !== materialActive) {
      materialActive = active;
      applyColors();
      document.documentElement.dataset.windowMaterial = active ? want : 'none';
    }
  } catch {
    materialActive = false;
  }
}

// ---------------------------------------------------------------------------

let listening = false;

function listenForSystemChanges(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (state.mode === 'system') applyColors();
  });
  // Windows has no change event for the accent colour here, so re-read it
  // whenever the window comes back to the front.
  window.addEventListener('focus', () => {
    if (state.bundle?.colorSource !== 'accent') return;
    void refreshAccent().then((changed) => changed && applyColors());
  });
}

/** Applies a bundle and light/dark mode to the whole page. */
export function applyTheme(bundle: ThemeBundle, mode: ThemeModeChoice): void {
  state.bundle = bundle;
  state.mode = mode;
  if (bundle.colorSource !== 'artwork') state.artworkSeed = null;
  listenForSystemChanges();
  applyLook(bundle);
  applyColors();

  void (async () => {
    await checkPlatform();
    if (bundle.colorSource === 'accent' && (await refreshAccent()) && state.bundle === bundle) applyColors();
    if (state.bundle === bundle) await syncWindowMaterial(bundle);
  })();
}

/** Seed colour of an image, cached by URL. */
async function seedFromImage(imageUrl: string): Promise<number | null> {
  const cached = imageSeedCache.get(imageUrl);
  if (cached !== undefined) return cached;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.referrerPolicy = 'no-referrer';
  img.src = sizedArtwork(imageUrl, 120);
  try {
    await img.decode();
  } catch {
    return null;
  }
  const seed = await sourceColorFromImage(img);
  if (!seed) return null;
  remember(imageSeedCache, imageUrl, seed);
  return seed;
}

let artworkRequest = 0;

/** Called when the artwork changes; only recolours when the theme follows the artwork. */
export async function applyArtworkTheme(imageUrl: string | null | undefined): Promise<void> {
  if (!imageUrl || state.bundle?.colorSource !== 'artwork') return;
  const request = ++artworkRequest;
  try {
    const seed = await seedFromImage(imageUrl);
    if (seed === null || request !== artworkRequest || state.bundle?.colorSource !== 'artwork') return;
    state.artworkSeed = seed;
    applyColors();
  } catch (err) {
    console.warn('[OurTube theme] Artwork colour skipped:', err);
  }
}

/** Swatches for previews: primary, secondary, tertiary and surface of a bundle. */
export function previewSwatches(bundle: ThemeBundle, dark: boolean): string[] {
  const seed = bundle.colorSource === 'accent' && state.accent ? argbFromHex(state.accent) : argbFromHex(bundle.seed);
  const t = schemeTokens(seed, bundle.scheme, dark, bundle.contrast);
  return [
    t['--md-sys-color-primary'],
    t['--md-sys-color-secondary-container'],
    t['--md-sys-color-tertiary'],
    t['--md-sys-color-surface-container']
  ];
}
