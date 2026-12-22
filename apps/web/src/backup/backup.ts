/**
 * Backup and restore: settings, themes, likes, playlists, lists and every
 * play, in one JSON file.
 *
 * Sign-ins are never in the file (Google, Discord, Last.fm, ListenBrainz), nor
 * are caches or things that only make sense on this PC. Restoring only adds:
 * nothing already in the app is deleted, and where both have the same item the
 * newer one wins.
 */
import { getVersion } from '@tauri-apps/api/app';
import { isDesktopApp } from '../api/desktop';
import { addPlays, allPlays, type ArchivedPlay } from '../stats/playArchive';
import { addToAccount, readAccount, savedAccountIds, useTasteStore } from '../store/tasteStore';
import type { TasteEntry, TrackMetadata } from '../types';

const FORMAT = 3;
const MAX_FILE_BYTES = 200 * 1024 * 1024;

/** Lists kept per YouTube channel, as `koda_<name>_<account>`. */
const LISTS = [
  'local_playlists', 'saved_playlists', 'hidden_playlists', 'followed_artists', 'subscribed_channels',
  'liked_videos', 'watch_later_videos', 'video_history', 'picked_artists', 'picked_genres',
  'deck_verdicts', 'taste_setup_done', 'play_log'
] as const;
type ListName = (typeof LISTS)[number];
const LIST_KEY = new RegExp(`^koda_(${LISTS.join('|')})_(.+)$`);

/** Sign-ins, caches, and state that belongs to this PC or this session. */
const NOT_SETTINGS =
  /auth|channel_id|tracker|scrobble|session|last_active|artist_photos|track_durations|notification|output_device|recent_searches/;

export function isSettingKey(key: string): boolean {
  return /^(koda_|ourtube[_:])/.test(key) && !LIST_KEY.test(key) && !NOT_SETTINGS.test(key);
}

const LYRICS_SETTINGS = 'ourtube:lyrics-settings';

/** The lyrics settings can hold a personal service key; it stays on this PC. */
function withoutKeys(key: string, value: string): string {
  if (key !== LYRICS_SETTINGS) return value;
  const { paxsenixKey: _mine, ...rest } = (parse(value) ?? {}) as Record<string, unknown>;
  return JSON.stringify(rest);
}

function keepOwnKeys(key: string, value: string): string {
  if (key !== LYRICS_SETTINGS) return value;
  const mine = (parse(localStorage.getItem(key)) ?? {}) as Record<string, unknown>;
  const theirs = (parse(value) ?? {}) as Record<string, unknown>;
  return JSON.stringify({ ...theirs, paxsenixKey: mine.paxsenixKey ?? '' });
}

export interface BackupAccount {
  id: string;
  /** Channel name, to recognise it on another PC. */
  name: string | null;
  lists: Partial<Record<ListName, unknown>>;
  liked: TrackMetadata[];
  history: TasteEntry[];
  plays: ArchivedPlay[];
}

export interface Backup {
  app: 'OurTube';
  format: number;
  createdAt: string;
  appVersion: string | null;
  settings: Record<string, string>;
  accounts: BackupAccount[];
}

export interface AccountChoice {
  id: string;
  name: string;
}

const storageId = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, '_');

/** The channels signed in here, under the ids their data is stored with. */
export function accountsHere(): AccountChoice[] {
  const active = useTasteStore.getState().activeAccountId;
  const out: AccountChoice[] = [];
  try {
    const auth = JSON.parse(localStorage.getItem('ourtube_auth_cache') || '{}');
    for (const a of auth.accounts ?? []) {
      for (const c of a.channels ?? []) out.push({ id: storageId(String(c.id)), name: String(c.name || 'YouTube channel') });
    }
  } catch {
    /* not signed in */
  }
  if (!out.some((a) => a.id === active)) out.unshift({ id: active, name: out.length ? 'This device' : 'This app' });
  return out;
}

const parse = (raw: string | null): unknown => {
  try {
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
};

export async function createBackup(): Promise<Backup> {
  const settings: Backup['settings'] = {};
  const lists = new Map<string, BackupAccount['lists']>();
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!;
    const list = LIST_KEY.exec(key);
    if (list) {
      const value = parse(localStorage.getItem(key));
      if (value === undefined) continue;
      const at = lists.get(list[2]) ?? {};
      at[list[1] as ListName] = value;
      lists.set(list[2], at);
    } else if (isSettingKey(key)) {
      settings[key] = withoutKeys(key, localStorage.getItem(key)!);
    }
  }

  const names = new Map(accountsHere().map((a) => [a.id, a.name]));
  const ids = new Set([...lists.keys(), ...(await savedAccountIds())]);
  const accounts: BackupAccount[] = [];
  for (const id of ids) {
    // A read that fails must fail the backup: a file that silently lacks the
    // likes is worse than no file.
    const [{ liked, history }, plays] = await Promise.all([readAccount(id), allPlays(id)]);
    const own = lists.get(id) ?? {};
    const hasLists = Object.values(own).some((v) =>
      Array.isArray(v) ? v.length > 0 : v && typeof v === 'object' ? Object.keys(v).length > 0 : false
    );
    if (!hasLists && !liked.length && !history.length && !plays.length) continue;
    accounts.push({ id, name: names.get(id) ?? null, lists: own, liked, history, plays });
  }

  return {
    app: 'OurTube',
    format: FORMAT,
    createdAt: new Date().toISOString(),
    appVersion: isDesktopApp() ? await getVersion().catch(() => null) : null,
    settings,
    accounts
  };
}

export function saveFile(name: string, text: string, type: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function summary(a: BackupAccount): string {
  const own = Array.isArray(a.lists.local_playlists) ? a.lists.local_playlists.length : 0;
  const log = Array.isArray(a.lists.play_log) ? a.lists.play_log.length : 0;
  const parts = [
    a.liked.length && count(a.liked.length, 'liked song'),
    own && count(own, 'playlist'),
    Math.max(a.plays.length, log) && count(Math.max(a.plays.length, log), 'play')
  ].filter(Boolean);
  return parts.join(', ') || 'Followed artists and other lists';
}

export async function downloadBackup(): Promise<string> {
  const backup = await createBackup();
  const day = new Date();
  const stamp = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  saveFile(`ourtube-backup-${stamp}.json`, JSON.stringify(backup), 'application/json');
  return backup.accounts.length ? backup.accounts.map(summary).join(' · ') : 'Settings only';
}

// ---- Reading a file ----------------------------------------------------------

type Item = Record<string, any>;
const isItem = (v: unknown): v is Item => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const items = (v: unknown, ok: (i: Item) => boolean): Item[] => (Array.isArray(v) ? v.filter((i) => isItem(i) && ok(i)) : []);

const song = (i: Item) => text(i.id) && text(i.title);
const LIST_CHECK: Partial<Record<ListName, (i: Item) => boolean>> = {
  local_playlists: (i) => text(i.id) && text(i.title) && Array.isArray(i.tracks),
  followed_artists: (i) => text(i.id) && text(i.name),
  subscribed_channels: (i) => text(i.id) && text(i.name),
  play_log: (i) => text(i.id) && text(i.trackId) && Number.isFinite(i.timestamp)
};

function cleanList(name: ListName, value: unknown): unknown {
  if (name === 'picked_artists' || name === 'picked_genres') return Array.isArray(value) ? value.filter(text) : [];
  if (name === 'deck_verdicts') {
    return isItem(value) ? Object.fromEntries(Object.entries(value).filter(([, v]) => ['YES', 'NO', 'LOVE'].includes(v as string))) : {};
  }
  if (name === 'taste_setup_done') return value === true;
  const list = items(value, LIST_CHECK[name] ?? song);
  return name === 'local_playlists' ? list.map((p) => ({ ...p, tracks: items(p.tracks, song) })) : list;
}

function cleanAccount(raw: Item): BackupAccount {
  const lists: BackupAccount['lists'] = {};
  for (const name of LISTS) if (isItem(raw.lists) && raw.lists[name] !== undefined) lists[name] = cleanList(name, raw.lists[name]);
  return {
    id: storageId(String(raw.id ?? '0_own')),
    name: text(raw.name) ? raw.name : null,
    lists,
    liked: items(raw.liked, song) as unknown as TrackMetadata[],
    history: items(raw.history, (i) => text(i.trackId) && Number.isFinite(i.playedAt)) as unknown as TasteEntry[],
    plays: items(raw.plays, (i) => text(i.id) && text(i.trackId) && Number.isFinite(i.at)) as unknown as ArchivedPlay[]
  };
}

/** The old export's settings, under the keys they are stored with. */
function oldSettings(s: unknown): Record<string, string> {
  if (!isItem(s)) return {};
  const out: Record<string, string> = {};
  const asJson = {
    themeMode: 'koda_theme_mode', themeBundle: 'ourtube_theme_bundle_v1', audioQuality: 'koda_audio_quality',
    videoQuality: 'koda_video_quality', crossfadeEnabled: 'koda_crossfade_enabled', crossfadeDuration: 'koda_crossfade_duration',
    autoLoadQueue: 'koda_auto_load_queue', saveListeningHistory: 'koda_save_history', audioNormalization: 'koda_audio_normalization',
    homeLayoutMode: 'koda_home_layout', filterExplicit: 'koda_filter_explicit'
  };
  const asText = { selectedPaletteId: 'koda_selected_palette', paletteStyle: 'koda_palette_style', playerStyle: 'koda_player_style' };
  for (const [name, key] of Object.entries(asJson)) if (s[name] !== undefined) out[key] = JSON.stringify(s[name]);
  for (const [name, key] of Object.entries(asText)) if (text(s[name])) out[key] = s[name];
  return out;
}

/** Throws a message for the user when the file isn't a usable backup. */
export function readBackup(content: string): Backup {
  let raw: any;
  try {
    raw = JSON.parse(content);
  } catch {
    throw new Error('This file isn’t a backup, or it is damaged.');
  }
  // Files from the old "Export Taste Profile".
  if (raw?.version === 2 && isItem(raw.taste)) {
    const t = raw.taste as Item;
    return {
      app: 'OurTube',
      format: 2,
      createdAt: String(raw.exportedAt ?? ''),
      appVersion: null,
      settings: oldSettings(raw.settings),
      accounts: [
        cleanAccount({
          id: useTasteStore.getState().activeAccountId,
          liked: t.likedTracks,
          history: t.history,
          lists: {
            saved_playlists: t.savedPlaylists, followed_artists: t.followedArtists, subscribed_channels: t.subscribedChannels,
            liked_videos: t.likedVideos, picked_artists: t.pickedArtists, picked_genres: t.pickedGenres, deck_verdicts: t.deckVerdicts
          }
        })
      ]
    };
  }
  if (raw?.app !== 'OurTube' || !Number.isFinite(raw.format)) throw new Error('This file isn’t an OurTube backup.');
  if (raw.format > FORMAT) throw new Error('This backup was made by a newer version of OurTube. Update the app first.');
  const settings = Object.fromEntries(
    Object.entries(isItem(raw.settings) ? raw.settings : {}).filter(([k, v]) => isSettingKey(k) && typeof v === 'string')
  ) as Record<string, string>;
  return {
    app: 'OurTube',
    format: raw.format,
    createdAt: String(raw.createdAt ?? ''),
    appVersion: text(raw.appVersion) ? raw.appVersion : null,
    settings,
    accounts: items(raw.accounts, () => true).map(cleanAccount)
  };
}

export async function openBackupFile(file: File): Promise<Backup> {
  if (file.size > MAX_FILE_BYTES) throw new Error('This file is too big to be an OurTube backup.');
  return readBackup(await file.text());
}

/** Where each account in the file most likely belongs here. '' = leave out. */
export function suggestTargets(backup: Backup, here: AccountChoice[]): string[] {
  const active = useTasteStore.getState().activeAccountId;
  return backup.accounts.map((a) => {
    // By name first: the same id can be somebody else's channel on another PC.
    const named = a.name ? here.filter((h) => h.name === a.name) : [];
    const match = named.find((h) => h.id === a.id) ?? named[0];
    if (match) return match.id;
    if (backup.accounts.length === 1) return active;
    return !a.name && here.some((h) => h.id === a.id) ? a.id : '';
  });
}

// ---- Restoring ---------------------------------------------------------------

const when = (i: Item): number => i.updatedAt ?? i.timestamp ?? i.likedAt ?? i.savedAt ?? i.followedAt ?? i.subscribedAt ?? i.hiddenAt ?? 0;

export function mergeList(name: ListName, mine: unknown, theirs: unknown): unknown {
  if (name === 'picked_artists' || name === 'picked_genres') {
    return [...new Set([...(Array.isArray(mine) ? mine : []), ...((theirs as string[]) ?? [])])];
  }
  if (name === 'deck_verdicts') return { ...(theirs as Item), ...(isItem(mine) ? mine : {}) };
  if (name === 'taste_setup_done') return mine === true || theirs === true;
  const byId = new Map<string, Item>();
  for (const i of Array.isArray(mine) ? (mine as Item[]) : []) byId.set(i.id, i);
  for (const i of theirs as Item[]) {
    const have = byId.get(i.id);
    if (!have || when(i) > when(have)) byId.set(i.id, i);
  }
  const all = [...byId.values()];
  if (name === 'play_log' || name === 'video_history') all.sort((a, b) => when(b) - when(a));
  return name === 'play_log' ? all.slice(0, 2000) : all;
}

/** Restores into the chosen accounts. Returns what couldn't be restored. */
export async function restoreBackup(backup: Backup, targets: string[], withSettings: boolean): Promise<string[]> {
  const problems: string[] = [];
  const store = (key: string, value: string, what: string) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      problems.push(what);
    }
  };
  for (const [i, account] of backup.accounts.entries()) {
    const id = targets[i];
    if (!id) continue;
    try {
      await addToAccount(id, account.liked, account.history);
    } catch {
      problems.push('liked songs and history');
    }
    try {
      await addPlays(id, account.plays);
    } catch {
      problems.push('all-time plays');
    }
    for (const name of LISTS) {
      if (account.lists[name] === undefined) continue;
      const key = `koda_${name}_${id}`;
      const merged = mergeList(name, parse(localStorage.getItem(key)), account.lists[name]);
      store(key, JSON.stringify(merged), name.replace(/_/g, ' '));
    }
  }
  if (withSettings) for (const [key, value] of Object.entries(backup.settings)) store(key, keepOwnKeys(key, value), 'some settings');
  // The page still holds the old lists in memory and would write them back.
  await useTasteStore.getState().loadInitialData(useTasteStore.getState().activeAccountId);
  return [...new Set(problems)];
}
