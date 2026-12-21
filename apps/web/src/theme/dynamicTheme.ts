import {
  sourceColorFromImage,
  Hct,
  SchemeExpressive,
  MaterialDynamicColors,
  hexFromArgb
} from '@material/material-color-utilities';
import { sizedArtwork } from '../api/artworkService';
import { applyArtworkTheme } from './themeEngine';

export interface ExtractedAlbumColors {
  dominant: string;
  secondary: string;
  accent: string;
  tertiary: string;
  surface: string;
}

/**
 * Extracts 4 coordinated colors for Chromatic Mist and dynamic theming
 */
export async function extractPaletteFromImage(imageUrl: string): Promise<ExtractedAlbumColors> {
  return new Promise((resolve) => {
    const fallback: ExtractedAlbumColors = {
      dominant: '#23477c',
      secondary: '#3f4759',
      accent: '#a8c7fa',
      tertiary: '#573e5e',
      surface: '#111318'
    };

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
          const scheme = new SchemeExpressive(hct, true, 0);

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
