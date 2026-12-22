/** What the command palette can do without the network: pages, settings, actions, styles, themes. */
import { isDesktopApp } from '../../api/desktop';
import { toggleMiniPlayer } from '../../api/desktopShell';
import { navigate, openTab } from '../../navigation/router';
import { openLibraryTab, openOverlay } from '../../store/overlayStore';
import { reviewYear } from '../stats/YearInReview';
import { usePlayerStore } from '../../store/playerStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useTasteStore } from '../../store/tasteStore';
import { THEME_PRESETS } from '../../theme/themeBundle';
import { PLAYER_STYLE_CATALOG } from '../player/styles/PlayerStyleCatalog';

export interface Command {
  id: string;
  title: string;
  hint?: string;
  icon: string;
  /** Extra words to match. */
  words?: string;
  keys?: string;
  run: () => void;
}

/** [section, title as shown in Settings, extra words] */
const SETTINGS: [string, string, string?][] = [
  ['account', 'Incognito Session', 'private history'],
  ['account', 'Switch Channel or Google Account', 'login sign in profile'],
  ['appearance', 'Theme Mode', 'dark light amoled system'],
  ['appearance', 'Theme Studio', 'colour palette shapes motion font'],
  ['appearance', 'Palette Chroma Style', 'colour vibrant expressive'],
  ['appearance', 'Player Styles', 'layout'],
  ['appearance', 'Ambient Background (Chromatic Mist)', 'gradient'],
  ['appearance', 'Reduce Motion', 'animation accessibility'],
  ['appearance', 'Bottom Soundwave Equalizer', 'visualizer wave'],
  ['playback', 'Audio Stream Quality', 'bitrate data saver'],
  ['playback', 'Audio Loudness Normalization', 'volume level'],
  ['playback', 'Lossless Extension Matching', 'flac addon hifi'],
  ['playback', 'Crossfade', 'fade transition'],
  ['playback', 'Auto-load Queue (Infinite Radio)', 'autoplay'],
  ['playback', 'Save Listening History', 'record'],
  ['discord', 'Discord Rich Presence', 'status'],
  ['scrobbling', 'Last.fm', 'scrobble'],
  ['scrobbling', 'ListenBrainz', 'scrobble'],
  ['storage', 'Clear Artwork & Lyrics Cache', 'free space'],
  ['storage', 'Back up everything', 'backup export save data'],
  ['storage', 'Restore a backup', 'import data'],
  ['about', 'Keyboard Shortcuts', 'keys']
];
const DESKTOP_SETTINGS: [string, string, string?][] = [
  ['playback', 'Keep playing in the tray', 'close window'],
  ['playback', 'Start with Windows', 'autostart startup login boot'],
  ['playback', 'OurTube title bar', 'window frame'],
  ['playback', 'Global hotkeys', 'shortcuts keyboard media keys'],
  ['playback', 'Sound', 'equalizer eq output device gapless speakers headphones'],
  ['playback', 'WASAPI Exclusive Mode', 'dac bit perfect']
];

export function openSetting(section: string, title?: string): void {
  usePlayerStore.getState().setExpanded(false);
  navigate({ tab: 'settings', section });
  if (!title) return;
  // The page renders first; then find the row by its title and point at it.
  let tries = 0;
  const find = () => {
    const root = document.getElementById('main-viewport');
    const label = [...(root?.querySelectorAll('span, h2, h3') ?? [])].find(
      (el) => el.childElementCount === 0 && el.textContent?.trim().toLowerCase() === title.toLowerCase()
    );
    if (!label) {
      if (tries++ < 20) setTimeout(find, 60);
      return;
    }
    const row = label.closest<HTMLElement>('[role="switch"], [role="button"]') ?? (label.parentElement?.parentElement as HTMLElement);
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    if (row.tabIndex >= 0) row.focus({ preventScroll: true });
    row.animate(
      [{ backgroundColor: 'transparent' }, { backgroundColor: 'color-mix(in srgb, var(--md-sys-color-primary) 26%, transparent)' }, { backgroundColor: 'transparent' }],
      { duration: 1500, easing: 'ease-out' }
    );
  };
  setTimeout(find, 60);
}

export function allCommands(): Command[] {
  const p = usePlayerStore.getState();
  const s = useSettingsStore.getState();
  const track = p.currentTrack;
  const list: Command[] = [];
  const go = (tab: Parameters<typeof openTab>[0]) => () => {
    p.setExpanded(false);
    openTab(tab);
  };

  if (track) {
    list.push(
      { id: 'toggle', title: p.isPlaying ? 'Pause' : 'Play', hint: track.title, icon: p.isPlaying ? 'pause' : 'play_arrow', keys: 'Space', words: 'play pause resume stop', run: p.togglePlay },
      { id: 'next', title: 'Next song', icon: 'skip_next', keys: 'N', words: 'skip', run: () => void p.nextTrack() },
      { id: 'prev', title: 'Previous song', icon: 'skip_previous', keys: 'P', words: 'back', run: () => void p.prevTrack() },
      { id: 'like', title: useTasteStore.getState().isLiked(track.id) ? 'Unlike this song' : 'Like this song', hint: track.title, icon: 'favorite', keys: 'H', words: 'heart favourite', run: () => useTasteStore.getState().toggleLikeTrack(track) },
      { id: 'lyrics', title: 'Lyrics', icon: 'lyrics', keys: 'C', words: 'words sing karaoke', run: () => { p.setExpanded(true); p.setLyricsOpen(true); } },
      { id: 'queue', title: 'Queue', icon: 'queue_music', keys: 'Q', words: 'up next', run: () => { p.setExpanded(true); p.setQueueOpen(true); } },
      { id: 'player', title: 'Open the full player', icon: 'open_in_full', words: 'now playing expand', run: () => p.setExpanded(true) }
    );
  }
  list.push(
    { id: 'shuffle', title: p.isShuffled ? 'Turn shuffle off' : 'Turn shuffle on', icon: 'shuffle', keys: 'S', run: p.toggleShuffle },
    { id: 'repeat', title: 'Change repeat', hint: p.repeatMode === 'off' ? 'Now off' : p.repeatMode === 'one' ? 'Now one song' : 'Now all', icon: 'repeat', keys: 'R', words: 'loop', run: p.toggleRepeat },
    { id: 'mute', title: p.isMuted ? 'Unmute' : 'Mute', icon: p.isMuted ? 'volume_up' : 'volume_off', keys: 'M', words: 'sound silence', run: p.toggleMute }
  );
  for (const minutes of [15, 30, 45, 60]) {
    list.push({ id: `sleep-${minutes}`, title: `Sleep timer: ${minutes} minutes`, icon: 'bedtime', words: 'stop timer night', run: () => p.setSleepTimer(minutes) });
  }
  if (p.sleepTimerMinutes !== null) list.push({ id: 'sleep-off', title: 'Turn off the sleep timer', icon: 'bedtime_off', words: 'cancel', run: () => p.setSleepTimer(null) });

  list.push(
    { id: 'go-home', title: 'Home', hint: 'Page', icon: 'home', run: go('home') },
    { id: 'go-search', title: 'Search', hint: 'Page', icon: 'search', run: go('search') },
    { id: 'go-library', title: 'Library', hint: 'Page', icon: 'library_music', words: 'playlists liked songs history', run: go('library') },
    { id: 'report', title: 'Report a problem', icon: 'bug_report', words: 'bug crash log help support issue feedback', run: () => openOverlay('report') },
    { id: 'go-settings', title: 'Settings', hint: 'Page', icon: 'settings', words: 'preferences options', run: go('settings') }
  );
  list.push(
    { id: 'year', title: `Your ${reviewYear()} in music`, icon: 'celebration', words: 'year in review wrapped replay recap stats', run: () => openOverlay('year') },
    { id: 'import', title: 'Import a playlist', icon: 'download', words: 'spotify csv exportify list', run: () => openOverlay('import') }
  );
  if (isDesktopApp()) {
    list.push({ id: 'files', title: 'On this PC', hint: 'Library', icon: 'hard_drive', words: 'local files folder flac mp3', run: () => { p.setExpanded(false); openLibraryTab('files'); } });
  }
  if (isDesktopApp()) list.push({ id: 'mini', title: 'Mini player', icon: 'picture_in_picture_alt', words: 'small window always on top', run: toggleMiniPlayer });

  for (const mode of ['system', 'light', 'dark', 'amoled'] as const) {
    list.push({ id: `mode-${mode}`, title: `${mode === 'amoled' ? 'AMOLED' : mode[0].toUpperCase() + mode.slice(1)} mode`, hint: s.themeMode === mode ? 'On now' : 'Theme', icon: mode === 'light' ? 'light_mode' : mode === 'system' ? 'contrast' : 'dark_mode', words: 'theme appearance night', run: () => s.setThemeMode(mode) });
  }
  for (const t of THEME_PRESETS) list.push({ id: `theme-${t.id}`, title: `Theme: ${t.name}`, icon: 'palette', words: 'colour look', run: () => s.applyThemePreset(t.id) });
  for (const m of PLAYER_STYLE_CATALOG) {
    list.push({ id: `style-${m.style}`, title: `Player style: ${m.label}`, hint: s.playerStyle === m.style ? 'On now' : undefined, icon: m.icon, words: 'layout', run: () => { p.setPlayerStyle(m.style); if (track) p.setExpanded(true); } });
  }
  for (const [section, title, words] of [...SETTINGS, ...(isDesktopApp() ? DESKTOP_SETTINGS : [])]) {
    list.push({ id: `set-${title}`, title, hint: 'Setting', icon: 'tune', words, run: () => openSetting(section, title) });
  }
  return list;
}

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * How well text matches what was typed: 0 = no. Every typed word must appear;
 * the start of the text beats the start of a word, which beats the middle.
 */
export function matchScore(query: string, text: string, extra = ''): number {
  const q = fold(query).trim();
  if (!q) return 0;
  const t = fold(text);
  if (t === q) return 100;
  if (t.startsWith(q)) return 80;
  const hay = `${t} ${fold(extra)}`;
  let score = 0;
  const words = q.split(/\s+/);
  for (const w of words) {
    const at = hay.indexOf(w);
    if (at < 0) return 0;
    const wordStart = at === 0 || /[^\p{L}\p{N}]/u.test(hay[at - 1]);
    // A word's middle only counts once enough is typed to mean something.
    if (!wordStart && w.length < 3) return 0;
    score += (wordStart ? 50 : 20) - (at >= t.length ? 15 : 0);
  }
  return score / words.length;
}
