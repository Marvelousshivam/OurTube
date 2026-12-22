/**
 * In-app navigation on top of the browser history, so Back and Forward work
 * everywhere: the header and title bar buttons, the mouse's side buttons,
 * Alt+Left/Right and, on the web, the browser's own buttons.
 *
 * Every page is a history entry with a readable hash (#home, #album/<id>,
 * #playlist/<id>, #artist/<id>), so a page also survives a reload. The entry's
 * state carries what the page shows before its data loads (title, cover).
 *
 * Videos (#watch?v=…) sit on the same history: opening one adds an entry that
 * remembers the page underneath. This module never imports the player store
 * (the store imports it), so the player registers what Back should close first.
 */
import { create } from 'zustand';

export type NavTab = 'home' | 'search' | 'subscriptions' | 'library' | 'settings';
export const NAV_TABS: NavTab[] = ['home', 'search', 'subscriptions', 'library', 'settings'];

export interface PlaylistRef {
  id: string;
  title: string;
  subtitle?: string;
  imageUrl?: string;
  author?: string;
}
export interface ArtistRef {
  id?: string;
  name: string;
  imageUrl?: string;
}

export interface Route {
  /** The dock tab the page belongs to. */
  tab: NavTab;
  playlist?: PlaylistRef;
  artist?: ArtistRef;
  /** The open section of Settings. */
  section?: string;
}

interface RouterState {
  route: Route;
  /** Position in this window's history, and the furthest entry ahead of it. */
  index: number;
  maxIndex: number;
}

interface EntryState {
  ot: { route: Route; index: number };
  [key: string]: unknown;
}

const MAX_KEY = 'ourtube_nav_max';
/** Scroll offset of each entry, to put a page back where it was. */
const scrolls = new Map<number, number>();
let currentScroll = 0;

const isAlbum = (id: string) => /^(?:playlist_)?(?:VL)?MPRE/.test(id);
const enc = encodeURIComponent;
function dec(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function hashFor(route: Route): string {
  if (route.artist) {
    const { id, name } = route.artist;
    return id ? `#artist/${enc(id)}?name=${enc(name)}` : `#artist?name=${enc(name)}`;
  }
  if (route.playlist) return `#${isAlbum(route.playlist.id) ? 'album' : 'playlist'}/${enc(route.playlist.id)}`;
  return route.section ? `#${route.tab}/${enc(route.section)}` : `#${route.tab}`;
}

/** Reads a page from a hash; null when it isn't one of ours (or is a video). */
export function parseHash(hash: string, tab: NavTab = 'home'): Route | null {
  const [path, query = ''] = hash.replace(/^#\/?/, '').split('?');
  if (NAV_TABS.includes(path as NavTab)) return { tab: path as NavTab };
  const slash = path.indexOf('/');
  const kind = slash < 0 ? path : path.slice(0, slash);
  const id = slash < 0 ? '' : dec(path.slice(slash + 1));
  if (kind === 'settings') return { tab: 'settings', section: id || undefined };
  if (kind === 'artist') {
    const name = new URLSearchParams(query).get('name') || '';
    return id || name ? { tab, artist: { id: id || undefined, name: name || 'Artist' } } : null;
  }
  if ((kind === 'album' || kind === 'playlist') && id) {
    return { tab, playlist: { id, title: kind === 'album' ? 'Album' : 'Playlist' } };
  }
  return null;
}

function readEntry(): EntryState['ot'] | null {
  const ot = (window.history.state as EntryState | null)?.ot;
  return ot && ot.route && NAV_TABS.includes(ot.route.tab) && typeof ot.index === 'number' ? ot : null;
}

function readMax(index: number): number {
  try {
    return Math.max(index, Number(sessionStorage.getItem(MAX_KEY)) || 0);
  } catch {
    return index;
  }
}
function saveMax(n: number): void {
  try {
    sessionStorage.setItem(MAX_KEY, String(n));
  } catch {
    /* private mode */
  }
}

function initial(): RouterState {
  if (typeof window === 'undefined') return { route: { tab: 'home' }, index: 0, maxIndex: 0 };
  const entry = readEntry();
  if (entry) return { ...entry, maxIndex: readMax(entry.index) };
  const route = parseHash(window.location.hash) ?? { tab: 'home' as const };
  saveMax(0);
  try {
    window.history.scrollRestoration = 'manual';
    window.history.replaceState({ ...(window.history.state || {}), ot: { route, index: 0 } }, '');
  } catch {
    /* sandboxed */
  }
  return { route, index: 0, maxIndex: 0 };
}

export const useRouter = create<RouterState>(initial);

function push(route: Route, hash: string, extra: Record<string, unknown> = {}, scroll = 0): void {
  const { index } = useRouter.getState();
  scrolls.set(index, currentScroll);
  const next = index + 1;
  // Entries ahead are gone now, and so are their scroll offsets.
  for (const key of scrolls.keys()) if (key >= next) scrolls.delete(key);
  window.history.pushState({ ...extra, ot: { route, index: next } }, '', hash);
  currentScroll = scroll;
  if (scroll) scrolls.set(next, scroll);
  saveMax(next);
  useRouter.setState({ route, index: next, maxIndex: next });
}

const sameRoute = (a: Route, b: Route) =>
  hashFor(a) === hashFor(b) && (Boolean(a.artist || a.playlist) || a.tab === b.tab);

/** Notes which section of Settings is open, without adding a step to go back through. */
export function noteSection(section: string): void {
  const { route, index } = useRouter.getState();
  if (route.tab !== 'settings' || route.section === section || window.location.hash.startsWith('#watch')) return;
  const next = { ...route, section };
  window.history.replaceState({ ot: { route: next, index } }, '', hashFor(next));
  useRouter.setState({ route: next });
}

/** Goes to a page. Does nothing (returns false) when it is already showing. */
export function navigate(route: Route): boolean {
  if (sameRoute(route, useRouter.getState().route) && !window.location.hash.startsWith('#watch')) return false;
  push(route, hashFor(route));
  return true;
}

export const openTab = (tab: NavTab) => navigate({ tab });

/** The tab a sub-page is filed under: the current one, but never Settings. */
const hostTab = (): NavTab => {
  const { tab } = useRouter.getState().route;
  return tab === 'settings' ? 'home' : tab;
};
export const openPlaylist = (playlist: PlaylistRef) => navigate({ tab: hostTab(), playlist });
export const openArtist = (artist: ArtistRef) => navigate({ tab: hostTab(), artist });

/** A video opened (id) or closed (null) over the current page. */
export function pushWatchEntry(videoId: string | null): void {
  const { route } = useRouter.getState();
  // The page underneath stays mounted, so keep it where it is scrolled.
  const top = currentScroll;
  if (videoId) push(route, `#watch?v=${enc(videoId)}`, { kodaWatchVideoId: videoId }, top);
  else push(route, hashFor(route), { kodaWatchVideoId: null }, top);
}

// ---- Back and forward ------------------------------------------------------

/** Closes what is open over the page; returns true if it closed something. */
type OverlayCloser = () => boolean;
let closeOverlay: OverlayCloser = () => false;
export function setOverlayCloser(fn: OverlayCloser): void {
  closeOverlay = fn;
}

export function goBack(): void {
  if (closeOverlay()) return;
  const { index } = useRouter.getState();
  if (index > 0) window.history.back();
  else openTab('home');
}

export function goForward(): void {
  const { index, maxIndex } = useRouter.getState();
  if (index < maxIndex) window.history.forward();
}

/** Called by the page area as it scrolls. */
export function reportScroll(top: number): void {
  currentScroll = top;
}
/** Where the current entry was scrolled to when it was left (0 if new). */
export function savedScroll(): number {
  return scrolls.get(useRouter.getState().index) ?? 0;
}

let started = false;

/** Listens for history moves, the mouse's side buttons and Alt+arrows. */
export function startRouter(): void {
  if (started || typeof window === 'undefined') return;
  started = true;

  window.addEventListener('popstate', () => {
    const before = useRouter.getState();
    scrolls.set(before.index, currentScroll);
    const entry = readEntry();
    if (entry) {
      currentScroll = scrolls.get(entry.index) ?? 0;
      useRouter.setState({ route: entry.route, index: entry.index, maxIndex: Math.max(before.maxIndex, entry.index) });
      return;
    }
    // A hash typed or linked by hand: the browser already added the entry.
    const route = parseHash(window.location.hash, hostTab());
    if (!route && !window.location.hash.startsWith('#watch')) return;
    const index = before.index + 1;
    const next = route ?? before.route;
    window.history.replaceState({ ot: { route: next, index } }, '');
    currentScroll = 0;
    saveMax(index);
    useRouter.setState({ route: next, index, maxIndex: index });
  });

  // Side buttons. The browser would also navigate on its own for these; that
  // would skip the overlay step, so its default is cancelled.
  const onMouse = (e: MouseEvent) => {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault();
    if (e.type === 'mouseup') {
      if (e.button === 3) goBack();
      else goForward();
    }
  };
  for (const type of ['mousedown', 'mouseup', 'auxclick'] as const) window.addEventListener(type, onMouse, true);

  window.addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    if (e.key === 'ArrowLeft') goBack();
    else goForward();
  });
}
