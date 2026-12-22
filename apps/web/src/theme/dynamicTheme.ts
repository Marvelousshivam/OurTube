import {
  sourceColorFromImage,
  Hct,
  SchemeExpressive,
  MaterialDynamicColors,
  hexFromArgb
} from '@material/material-color-utilities';
import { sizedArtwork } from '../api/artworkService';
import { applyArtworkTheme, currentThemeTokens } from './themeEngine';

export interface ExtractedAlbumColors {
  dominant: string;
  secondary: string;
  accent: string;
  tertiary: string;
  surface: string;
}

const FALLBACK_DARK: ExtractedAlbumColors = {
  dominant: '#23477c',
  secondary: '#3f4759',
  accent: '#a8c7fa',
  tertiary: '#573e5e',
  surface: '#111318'
};
const FALLBACK_LIGHT: ExtractedAlbumColors = {
  dominant: '#d6e3ff',
  secondary: '#dae2f9',
  accent: '#415f91',
  tertiary: '#fbd7fc',
  surface: '#ffffff'
};

/**
 * Colours to use when the artwork can't be read: the current theme's own,
 * when they match the mode asked for, else a neutral blue set.
 */
export function fallbackAlbumColors(dark: boolean): ExtractedAlbumColors {
  const t = currentThemeTokens();
  const themeIsDark = typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark';
  if (t['--md-sys-color-primary-container'] && themeIsDark === dark) {
    return {
      dominant: t['--md-sys-color-primary-container'],
      secondary: t['--md-sys-color-secondary-container'],
      accent: t['--md-sys-color-primary'],
      tertiary: t['--md-sys-color-tertiary-container'],
      surface: t['--md-sys-color-surface-container-lowest'] || (dark ? FALLBACK_DARK.surface : FALLBACK_LIGHT.surface)
    };
  }
  return dark ? FALLBACK_DARK : FALLBACK_LIGHT;
}

/**
 * Extracts 4 coordinated colors for Chromatic Mist and dynamic theming, from
 * the dark or the light version of the artwork's scheme.
 */
export async function extractPaletteFromImage(imageUrl: string, dark = true): Promise<ExtractedAlbumColors> {
  return new Promise((resolve) => {
    const fallback = fallbackAlbumColors(dark);

    try {
      const img = new Image();
      img.crossOrigin = 'Anonymous';
      img.referrerPolicy = 'no-referrer';
      img.src = sizedArtwork(imageUrl, 120);

      img.onload = async () => {
        try {
          const seedColor = await sourceColorFromImage(img);
          if (!seedColor) {
            resolve(fallback);
            return;
          }

          const hct = Hct.fromInt(seedColor);
          const scheme = new SchemeExpressive(hct, dark, 0);

          resolve({
            dominant: hexFromArgb(MaterialDynamicColors.primaryContainer.getArgb(scheme)),
            secondary: hexFromArgb(MaterialDynamicColors.secondaryContainer.getArgb(scheme)),
            accent: hexFromArgb(MaterialDynamicColors.primary.getArgb(scheme)),
            tertiary: hexFromArgb(MaterialDynamicColors.tertiaryContainer.getArgb(scheme)),
            surface: hexFromArgb(MaterialDynamicColors.surfaceContainerLowest.getArgb(scheme))
          });
        } catch {
          resolve(fallback);
        }
      };

      img.onerror = () => {
        resolve(fallback);
      };
    } catch {
      resolve(fallback);
    }
  });
}

/**
 * Recolours the app from an artwork image when the theme's colour source is
 * the artwork (themeEngine.ts decides; other sources ignore this).
 */
export async function applyDynamicThemeFromImage(imageUrl: string): Promise<void> {
  await applyArtworkTheme(imageUrl);
}
