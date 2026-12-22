/**
 * Every play, kept for a year in review. The play log in tasteStore is for
 * recent history and holds 2,000 entries; this keeps them all, small, in
 * IndexedDB, one database per account.
 */
import { openDB, type IDBPDatabase } from 'idb';
import type { PlayLogEntry } from '../store/tasteStore';

export interface ArchivedPlay {
  /** Same id as the play log entry, so the two never double up. */
  id: string;
  trackId: string;
  title: string;
  artist: string;
  album?: string;
  image?: string;
  duration: number;
  at: number;
}

const dbs = new Map<string, Promise<IDBPDatabase>>();

function open(account: string): Promise<IDBPDatabase> {
  let db = dbs.get(account);
  if (!db) {
    db = openDB(`ourtube_plays_${account}`, 1, {
      upgrade(d) {
        d.createObjectStore('plays', { keyPath: 'id' }).createIndex('at', 'at');
      }
    });
    dbs.set(account, db);
  }
  return db;
}

const slim = (p: PlayLogEntry): ArchivedPlay => ({
  id: p.id,
  trackId: p.trackId,
  title: p.title,
  artist: p.artist,
  album: p.album,
  image: p.thumbnailUrl,
  duration: p.duration,
  at: p.timestamp
});

export async function archivePlays(account: string, plays: PlayLogEntry[]): Promise<void> {
  if (!plays.length) return;
  try {
    const tx = (await open(account)).transaction('plays', 'readwrite');
    await Promise.all([...plays.map((p) => tx.store.put(slim(p))), tx.done]);
  } catch (err) {
    console.warn('[OurTube] Play not archived:', err);
  }
}

/** Makes the archive match a removal from history (same ids gone from the log). */
export async function forgetPlays(account: string, match: (p: ArchivedPlay) => boolean): Promise<void> {
  try {
    const tx = (await open(account)).transaction('plays', 'readwrite');
    for (let c = await tx.store.openCursor(); c; c = await c.continue()) if (match(c.value)) await c.delete();
    await tx.done;
  } catch {
    /* nothing archived yet */
  }
}

/** Empties the archive and returns what was in it, so clearing history can be undone. */
export async function takePlays(account: string): Promise<ArchivedPlay[]> {
  try {
    const tx = (await open(account)).transaction('plays', 'readwrite');
    const all = (await tx.store.getAll()) as ArchivedPlay[];
    await tx.store.clear();
    await tx.done;
    return all;
  } catch {
    return [];
  }
}
export async function putPlays(account: string, plays: ArchivedPlay[]): Promise<void> {
  try {
    const tx = (await open(account)).transaction('plays', 'readwrite');
    await Promise.all([...plays.map((p) => tx.store.put(p)), tx.done]);
  } catch {
    /* archive unavailable */
  }
}

/** Every archived play of an account (for a backup). */
export async function allPlays(account: string): Promise<ArchivedPlay[]> {
  return (await open(account)).getAll('plays');
}

/** Adds plays from a backup. Unlike putPlays, a failure is reported. */
export async function addPlays(account: string, plays: ArchivedPlay[]): Promise<void> {
  if (!plays.length) return;
  const tx = (await open(account)).transaction('plays', 'readwrite');
  for (const p of plays) void tx.store.put(p);
  await tx.done;
}

/** Plays between two times, oldest first, from the archive and the recent log together. */
export async function playsBetween(account: string, from: number, to: number, recent: PlayLogEntry[]): Promise<ArchivedPlay[]> {
  const all = new Map<string, ArchivedPlay>();
  try {
    const db = await open(account);
    for (const p of (await db.getAllFromIndex('plays', 'at', IDBKeyRange.bound(from, to, false, true))) as ArchivedPlay[]) all.set(p.id, p);
  } catch {
    /* use the log alone */
  }
  for (const p of recent) if (p.timestamp >= from && p.timestamp < to) all.set(p.id, slim(p));
  return [...all.values()].sort((a, b) => a.at - b.at);
}
