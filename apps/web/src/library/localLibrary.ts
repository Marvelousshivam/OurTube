/**
 * Songs from the user's own folders (desktop only). Rust scans and serves
 * them; this turns them into tracks the player, queue, likes and playlists
 * treat like any other. Their ids start with "local_".
 */
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { create } from 'zustand';
import { isDesktopApp } from '../api/desktop';
import type { TrackMetadata } from '../types';

interface RawSong {
  id: string;
  path: string;
  added: number;
  title: string;
  artist: string;
  album: string | null;
  albumArtist: string | null;
  track: number | null;
  disc: number | null;
  year: number | null;
  duration: number;
  codec: string;
  sampleRate: number | null;
  bitDepth: number | null;
  bitrate: number | null;
  hasCover: boolean;
}
interface Snapshot {
  folders: { path: string; available: boolean }[];
  songs: RawSong[];
}

export interface LocalSong extends Omit<RawSong, 'id'> {
  id: string;
  metadata: TrackMetadata;
}

interface LocalLibraryState {
  loaded: boolean;
  folders: Snapshot['folders'];
  songs: LocalSong[];
  scanning: boolean;
  progress: [done: number, total: number] | null;
  error: string | null;
}

export const useLocalLibrary = create<LocalLibraryState>(() => ({
  loaded: false,
  folders: [],
  songs: [],
  scanning: false,
  progress: null,
  error: null
}));

const byId = new Map<string, LocalSong>();
const PREFIX = 'local_';

export const isLocalTrack = (id: string | null | undefined): boolean => Boolean(id?.startsWith(PREFIX));

function toSong(raw: RawSong): LocalSong {
  const id = PREFIX + raw.id;
  const cover = raw.hasCover ? convertFileSrc(raw.id, 'ourart') : '';
  return {
    ...raw,
    id,
    metadata: {
      id,
      title: raw.title,
      artist: raw.artist,
      album: raw.album ?? undefined,
      duration: raw.duration,
      thumbnailUrl: cover,
      highResThumbnailUrl: cover || undefined
    } as TrackMetadata
  };
}

function apply(snap: Snapshot | null): void {
  if (!snap) return;
  const songs = snap.songs.map(toSong);
  byId.clear();
  songs.forEach((s) => byId.set(s.id, s));
  useLocalLibrary.setState({ loaded: true, folders: snap.folders, songs });
}

async function run(command: string, args?: Record<string, unknown>): Promise<void> {
  if (useLocalLibrary.getState().scanning) return;
  useLocalLibrary.setState({ scanning: true, error: null });
  try {
    apply(await invoke<Snapshot | null>(command, args));
  } catch (e) {
    useLocalLibrary.setState({ error: e instanceof Error ? e.message : String(e) });
  } finally {
    useLocalLibrary.setState({ scanning: false, progress: null });
  }
}

export const addMusicFolder = () => run('library_add_folder');
export const removeMusicFolder = (path: string) => run('library_remove_folder', { path });
export const rescanMusic = () => run('library_rescan');

let started = false;
export function startLocalLibrary(): void {
  if (started || !isDesktopApp()) return;
  started = true;
  listen<[number, number]>('library-progress', (e) => useLocalLibrary.setState({ progress: e.payload })).catch(() => {});
  invoke<Snapshot>('library_get')
    .then((snap) => {
      apply(snap);
      // Pick up files added or removed since last time, once startup is quiet.
      if (snap?.folders.length) window.setTimeout(() => void rescanMusic(), 8000);
    })
    .catch(() => {});
}

export const localSong = (id: string): LocalSong | undefined => byId.get(id);

let port: Promise<number> | null = null;

/** Where the player streams a local song from, or null if it's no longer in the library. */
export async function localStreamUrl(id: string): Promise<string | null> {
  // Playing right after launch: the index may still be loading.
  for (let i = 0; i < 20 && !useLocalLibrary.getState().loaded; i++) await new Promise((r) => setTimeout(r, 100));
  if (!byId.has(id)) return null;
  port ??= invoke<number>('stream_port');
  return `http://127.0.0.1:${await port}/file?id=${encodeURIComponent(id.slice(PREFIX.length))}`;
}

export const isLosslessCodec = (codec: string): boolean => codec === 'FLAC' || codec === 'WAV';
