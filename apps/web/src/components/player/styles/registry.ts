/** Every player style by name. They all take PlayerStyleProps. */
import type { PlayerStyle } from '../../../types';
import type { PlayerStyleProps } from '../base/types';
import { BentoPlayer } from './BentoPlayer';
import { CanvasPlayer } from './CanvasPlayer';
import { CassettePlayer } from './CassettePlayer';
import { ClassicPlayer } from './ClassicPlayer';
import { CompactPlayer } from './CompactPlayer';
import { DialPlayer } from './DialPlayer';
import { EditorialPlayer } from './EditorialPlayer';
import { ExpressivePlayer } from './ExpressivePlayer';
import { GesturePlayer } from './GesturePlayer';
import { HeroPlayer } from './HeroPlayer';
import { MorphPlayer } from './MorphPlayer';
import { MotionPlayer } from './MotionPlayer';
import { PosterPlayer } from './PosterPlayer';
import { SpectrumPlayer } from './SpectrumPlayer';
import { StackPlayer } from './StackPlayer';
import { StagePlayer } from './StagePlayer';
import { VinylPlayer } from './VinylPlayer';
import { ZenPlayer } from './ZenPlayer';

export const PLAYER_STYLES: Record<PlayerStyle, React.ComponentType<PlayerStyleProps>> = {
  EXPRESSIVE: ExpressivePlayer,
  STAGE: StagePlayer,
  VINYL: VinylPlayer,
  CASSETTE: CassettePlayer,
  SPECTRUM: SpectrumPlayer,
  POSTER: PosterPlayer,
  STACK: StackPlayer,
  MOTION: MotionPlayer,
  ZEN: ZenPlayer,
  COMPACT: CompactPlayer,
  EDITORIAL: EditorialPlayer,
  CLASSIC: ClassicPlayer,
  BENTO: BentoPlayer,
  CANVAS: CanvasPlayer,
  HERO: HeroPlayer,
  MORPH: MorphPlayer,
  DIAL: DialPlayer,
  GESTURE: GesturePlayer,
  // An older name for Gesture, still in some saved settings.
  STICKER: GesturePlayer
};

/** Styles that fill the window and place the side panel themselves. */
export const FULL_BLEED: ReadonlySet<PlayerStyle> = new Set(['STAGE', 'MOTION', 'ZEN']);
