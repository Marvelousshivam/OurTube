/**
 * Scrobbling to Last.fm and ListenBrainz.
 *
 * A song counts once it has really been listened to (seeking doesn't count):
 * half its length or four minutes, whichever comes first, and only songs over
 * 30 seconds. Counted songs go into an outbox kept on this device and are sent
 * in batches, so nothing is lost while offline or if a service is down; the
 * outbox is retried when the connection comes back and every two minutes.
 * "Now playing" is sent when a song starts and is never queued.
 *
 * Only music is scrobbled, not videos. The desktop app sends through a Rust
 * command (no CORS); the web app uses fetch.
 */
import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { isDesktopApp } from '../api/desktop';
import { usePlayerStore } from '../store/playerStore';
import { isPlaceholderDuration } from '../playback/durations';
import { isLocalTrack } from '../library/localLibrary';
import { md5 } from './md5';
import type { TrackMetadata } from '../types';

export type ScrobbleService = 'lastfm' | 'listenbrainz';

interface LastfmAccount {
  apiKey: string;
  apiSecret: string;
  sessionKey?: string;
  username?: string;
}
interface ListenBrainzAccount {
  token: string;
  username: string;
}

interface OutboxEntry {
  id: string;
  artist: string;
  track: string;
  album?: string;
  duration?: number;
  /** Unix seconds when the song started. */
  timestamp: number;
  videoId: string;
  lastfm: boolean;
  listenbrainz: boolean;
}

interface ScrobbleState {
  lastfm: LastfmAccount | null;
  listenbrainz: ListenBrainzAccount | null;
  /** Per service: scrobble while connected. */
  lastfmOn: boolean;
  listenbrainzOn: boolean;
  pending: number;
  sentThisSession: number;
  lastSentAt: number | null;
  lastError: { service: ScrobbleService; message: string } | null;
  /** Waiting for the user to allow access on last.fm. */
  lastfmAuth: { url: string } | null;
}

const SETTINGS_KEY = 'ourtube_scrobble_v1';
const OUTBOX_KEY = 'ourtube_scrobble_outbox_v1';
const OUTBOX_LIMIT = 3000;
const LASTFM_API = 'https://ws.audioscrobbler.com/2.0/';
const LB_API = 'https://api.listenbrainz.org/1/';
const CLIENT = 'OurTube';

// ---- persistence -----------------------------------------------------------

function loadSettings(): Pick<ScrobbleState, 'lastfm' | 'listenbrainz' | 'lastfmOn' | 'listenbrainzOn'> {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    const lastfm =
      raw.lastfm && typeof raw.lastfm.apiKey === 'string' && typeof raw.lastfm.apiSecret === 'string' ? (raw.lastfm as LastfmAccount) : null;
    const listenbrainz =
      raw.listenbrainz && typeof raw.listenbrainz.token === 'string' ? (raw.listenbrainz as ListenBrainzAccount) : null;
    return { lastfm, listenbrainz, lastfmOn: raw.lastfmOn !== false, listenbrainzOn: raw.listenbrainzOn !== false };
  } catch {
    return { lastfm: null, listenbrainz: null, lastfmOn: true, listenbrainzOn: true };
  }
}

function saveSettings(s: ScrobbleState): void {
  try {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ lastfm: s.lastfm, listenbrainz: s.listenbrainz, lastfmOn: s.lastfmOn, listenbrainzOn: s.listenbrainzOn })
    );
  } catch {
    /* storage full or blocked */
  }
}

function loadOutbox(): OutboxEntry[] {
  try {
    const list = JSON.parse(localStorage.getItem(OUTBOX_KEY) || '[]');
    return Array.isArray(list) ? list.filter((e) => e && typeof e.track === 'string' && typeof e.timestamp === 'number') : [];
  } catch {
    return [];
  }
}

let outbox: OutboxEntry[] = loadOutbox();

function saveOutbox(): void {
  outbox = outbox.filter((e) => e.lastfm || e.listenbrainz);
  if (outbox.length > OUTBOX_LIMIT) outbox = outbox.slice(-OUTBOX_LIMIT);
  try {
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox));
  } catch {
    /* storage full */
  }
  useScrobbleStore.setState({ pending: outbox.length });
}

export const useScrobbleStore = create<ScrobbleState>(() => ({
  ...loadSettings(),
  pending: outbox.length,
  sentThisSession: 0,
  lastSentAt: null,
  lastError: null,
  lastfmAuth: null
}));

useScrobbleStore.subscribe((s, prev) => {
  if (s.lastfm !== prev.lastfm || s.listenbrainz !== prev.listenbrainz || s.lastfmOn !== prev.lastfmOn || s.listenbrainzOn !== prev.listenbrainzOn) {
    saveSettings(s);
  }
});

const lastfmReady = (s = useScrobbleStore.getState()) => Boolean(s.lastfmOn && s.lastfm?.sessionKey);
const listenbrainzReady = (s = useScrobbleStore.getState()) => Boolean(s.listenbrainzOn && s.listenbrainz?.token);

// ---- HTTP ------------------------------------------------------------------

interface HttpResult {
  status: number;
  body: string;
}

async function http(url: string, method: 'GET' | 'POST', headers: Record<string, string>, body?: string): Promise<HttpResult> {
  if (isDesktopApp()) {
    return invoke<HttpResult>('scrobble_http', { request: { url, method, headers: Object.entries(headers), body } });
  }
  const res = await fetch(url, { method, headers, body });
  return { status: res.status, body: await res.text() };
}

function parseJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

class ServiceError extends Error {
  constructor(
    message: string,
    /** The account needs reconnecting; stop sending until it is. */
    readonly fatal: boolean,
    /** The data was refused; drop it rather than retry forever. */
    readonly reject = false
  ) {
    super(message);
  }
}

// ---- Last.fm ---------------------------------------------------------------

function lastfmSign(params: Record<string, string>, secret: string): string {
  const base = Object.keys(params)
    .filter((k) => k !== 'format' && k !== 'callback')
    .sort()
    .map((k) => k + params[k])
    .join('');
  return md5(base + secret);
}

async function lastfmCall(method: string, params: Record<string, string>, account: Pick<LastfmAccount, 'apiKey' | 'apiSecret'>): Promise<any> {
  const all: Record<string, string> = { ...params, method, api_key: account.apiKey };
  all.api_sig = lastfmSign(all, account.apiSecret);
  all.format = 'json';
  const res = await http(LASTFM_API, 'POST', { 'Content-Type': 'application/x-www-form-urlencoded' }, new URLSearchParams(all).toString());
  const json = parseJson(res.body);
  if (json?.error) {
    const code = Number(json.error);
    const message = String(json.message || `Last.fm error ${code}`);
    // 4 auth failed, 9 bad session, 10 bad key, 13 bad signature, 26 suspended key.
    if ([4, 9, 10, 13, 26].includes(code)) throw new ServiceError(message, true);
    // 11 offline, 16 temporary, 29 rate limit: retry later.
    if ([11, 16, 29].includes(code)) throw new ServiceError(message, false);
    // 14 not yet authorized (during sign-in) and anything else: let the caller decide.
    const err = new ServiceError(message, false, code === 6);
    (err as any).code = code;
    throw err;
  }
  if (res.status >= 500 || res.status === 0) throw new ServiceError(`Last.fm is unavailable (${res.status})`, false);
  if (!json) throw new ServiceError('Unexpected reply from Last.fm', false);
  return json;
}

function lastfmTrackParams(e: Pick<OutboxEntry, 'artist' | 'track' | 'album' | 'duration'>, suffix = ''): Record<string, string> {
  const p: Record<string, string> = { [`artist${suffix}`]: e.artist, [`track${suffix}`]: e.track };
  if (e.album) p[`album${suffix}`] = e.album;
  if (e.duration) p[`duration${suffix}`] = String(Math.round(e.duration));
  return p;
}

async function lastfmScrobble(batch: OutboxEntry[]): Promise<void> {
  const s = useScrobbleStore.getState();
  if (!s.lastfm?.sessionKey) return;
  const params: Record<string, string> = { sk: s.lastfm.sessionKey };
  batch.forEach((e, i) => {
    Object.assign(params, lastfmTrackParams(e, `[${i}]`), { [`timestamp[${i}]`]: String(e.timestamp) });
  });
  await lastfmCall('track.scrobble', params, s.lastfm);
}

// ---- ListenBrainz ----------------------------------------------------------

function lbMetadata(e: Pick<OutboxEntry, 'artist' | 'track' | 'album' | 'duration' | 'videoId'>) {
  return {
    artist_name: e.artist,
    track_name: e.track,
    ...(e.album ? { release_name: e.album } : {}),
    additional_info: {
      ...(e.duration ? { duration_ms: Math.round(e.duration * 1000) } : {}),
      media_player: CLIENT,
      submission_client: CLIENT,
      ...(isLocalTrack(e.videoId)
        ? {}
        : { music_service: 'music.youtube.com', origin_url: `https://music.youtube.com/watch?v=${e.videoId}` })
    }
  };
}

async function lbSubmit(listenType: 'single' | 'import' | 'playing_now', payload: unknown[]): Promise<void> {
  const token = useScrobbleStore.getState().listenbrainz?.token;
  if (!token) return;
  const res = await http(
    `${LB_API}submit-listens`,
    'POST',
    { Authorization: `Token ${token}`, 'Content-Type': 'application/json' },
    JSON.stringify({ listen_type: listenType, payload })
  );
  if (res.status === 200) return;
  const message = parseJson(res.body)?.error || `ListenBrainz error ${res.status}`;
  if (res.status === 401) throw new ServiceError(message, true);
  if (res.status === 400) throw new ServiceError(message, false, true);
  throw new ServiceError(message, false);
}

async function lbScrobble(batch: OutboxEntry[]): Promise<void> {
  await lbSubmit(
    batch.length === 1 ? 'single' : 'import',
    batch.map((e) => ({ listened_at: e.timestamp, track_metadata: lbMetadata(e) }))
  );
}

// ---- outbox ----------------------------------------------------------------

let flushing = false;

function noteError(service: ScrobbleService, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  useScrobbleStore.setState({ lastError: { service, message } });
  if (err instanceof ServiceError && err.fatal) {
    // The account no longer works: keep the outbox, stop until reconnected.
    if (service === 'lastfm') {
      const acc = useScrobbleStore.getState().lastfm;
      if (acc) useScrobbleStore.setState({ lastfm: { apiKey: acc.apiKey, apiSecret: acc.apiSecret } });
    } else {
      useScrobbleStore.setState({ listenbrainz: null });
    }
  }
}

async function sendPending(service: ScrobbleService, size: number, send: (b: OutboxEntry[]) => Promise<void>): Promise<void> {
  for (;;) {
    const batch = outbox.filter((e) => e[service]).slice(0, size);
    if (!batch.length) return;
    try {
      await send(batch);
    } catch (err) {
      if (err instanceof ServiceError && err.reject) {
        // Refused data would block the queue forever: drop this batch.
        batch.forEach((e) => (e[service] = false));
        saveOutbox();
        noteError(service, err);
        continue;
      }
      noteError(service, err);
      return;
    }
    batch.forEach((e) => (e[service] = false));
    saveOutbox();
    useScrobbleStore.setState((s) => ({ sentThisSession: s.sentThisSession + batch.length, lastSentAt: Date.now(), lastError: s.lastError?.service === service ? null : s.lastError }));
  }
}

export async function flushOutbox(): Promise<void> {
  if (flushing || !outbox.length) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  flushing = true;
  try {
    if (lastfmReady()) await sendPending('lastfm', 50, lastfmScrobble);
    if (listenbrainzReady()) await sendPending('listenbrainz', 100, lbScrobble);
  } finally {
    flushing = false;
  }
}

function enqueue(e: Omit<OutboxEntry, 'id' | 'lastfm' | 'listenbrainz'>): void {
  const lastfm = lastfmReady();
  const listenbrainz = listenbrainzReady();
  if (!lastfm && !listenbrainz) return;
  outbox.push({ ...e, id: `${e.videoId}-${e.timestamp}`, lastfm, listenbrainz });
  saveOutbox();
  void flushOutbox();
}

// ---- what to send ----------------------------------------------------------

function cleanArtist(artist: string): string {
  return artist.replace(/\s*-\s*Topic$/i, '').split(' • ')[0].trim();
}

function describe(track: TrackMetadata, duration: number) {
  return {
    artist: cleanArtist(track.artist || ''),
    track: track.title,
    album: track.album && track.album !== track.title ? track.album : undefined,
    duration: duration > 0 ? duration : undefined,
    videoId: track.id
  };
}

async function sendNowPlaying(track: TrackMetadata, duration: number): Promise<void> {
  const info = describe(track, duration);
  if (!info.artist || !info.track) return;
  const s = useScrobbleStore.getState();
  if (lastfmReady(s) && s.lastfm?.sessionKey) {
    lastfmCall('track.updateNowPlaying', { ...lastfmTrackParams(info), sk: s.lastfm.sessionKey }, s.lastfm).catch((err) => {
      if (err instanceof ServiceError && err.fatal) noteError('lastfm', err);
    });
  }
  if (listenbrainzReady(s)) {
    lbSubmit('playing_now', [{ track_metadata: lbMetadata(info) }]).catch((err) => {
      if (err instanceof ServiceError && err.fatal) noteError('listenbrainz', err);
    });
  }
}

/** When a play has been listened to long enough to count. */
export function scrobbleThreshold(duration: number): number | null {
  if (duration > 0 && duration <= 30) return null;
  return duration > 0 ? Math.min(240, duration / 2) : 240;
}

interface PlayState {
  trackId: string;
  startedAt: number;
  listened: number;
  lastTime: number;
  nowPlayingSent: boolean;
  counted: boolean;
}

let play: PlayState | null = null;
let started = false;

export function startScrobbler(): void {
  if (started) return;
  started = true;

  usePlayerStore.subscribe((s) => {
    const track = s.currentTrack;
    if (!track || s.playbackMode !== 'music') {
      play = null;
      return;
    }
    const rawDuration = s.duration || track.duration || 0;
    const duration = s.duration > 0 || !isPlaceholderDuration(rawDuration) ? rawDuration : 0;
    const t = s.currentTime || 0;

    // A new play: another song, or the same one starting over (repeat one).
    const restarted = play && play.trackId === track.id && duration > 0 && play.lastTime > duration - 6 && t < 3;
    if (!play || play.trackId !== track.id || restarted) {
      play = { trackId: track.id, startedAt: Math.floor(Date.now() / 1000), listened: 0, lastTime: t, nowPlayingSent: false, counted: false };
    }

    if (s.isPlaying && !play.nowPlayingSent) {
      play.nowPlayingSent = true;
      void sendNowPlaying(track, duration);
    }

    const delta = t - play.lastTime;
    // Only time that actually played: a jump forward or back is a seek.
    if (s.isPlaying && delta > 0 && delta <= 3) play.listened += delta;
    play.lastTime = t;

    const threshold = scrobbleThreshold(duration);
    if (!play.counted && threshold !== null && play.listened >= threshold) {
      play.counted = true;
      const info = describe(track, duration);
      if (info.artist && info.track) enqueue({ ...info, timestamp: play.startedAt });
    }
  });

  window.addEventListener('online', () => void flushOutbox());
  window.setInterval(() => void flushOutbox(), 120_000);
  window.setTimeout(() => void flushOutbox(), 5_000);
}

// ---- accounts --------------------------------------------------------------

export async function connectListenBrainz(token: string): Promise<string> {
  const clean = token.trim();
  if (!clean) throw new Error('Paste your ListenBrainz user token.');
  const res = await http(`${LB_API}validate-token`, 'GET', { Authorization: `Token ${clean}` });
  const json = parseJson(res.body);
  if (!json?.valid) throw new Error(json?.message || 'That token wasn’t accepted.');
  useScrobbleStore.setState({ listenbrainz: { token: clean, username: json.user_name }, listenbrainzOn: true, lastError: null });
  void flushOutbox();
  return json.user_name;
}

let authPoll: number | null = null;

function openExternal(url: string): void {
  if (isDesktopApp()) invoke('plugin:opener|open_url', { url }).catch(() => window.open(url, '_blank'));
  else window.open(url, '_blank', 'noopener');
}

/**
 * Starts Last.fm's desktop sign-in: opens last.fm in the browser to allow
 * access, then waits (up to 10 minutes) for the user to do so.
 */
export async function beginLastfmAuth(apiKey: string, apiSecret: string): Promise<void> {
  const account = { apiKey: apiKey.trim(), apiSecret: apiSecret.trim() };
  if (!/^[0-9a-f]{32}$/i.test(account.apiKey) || !/^[0-9a-f]{32}$/i.test(account.apiSecret)) {
    throw new Error('The API key and shared secret are each 32 letters and digits.');
  }
  cancelLastfmAuth();
  const { token } = await lastfmCall('auth.getToken', {}, account);
  if (!token) throw new Error('Last.fm didn’t return a sign-in token.');
  const url = `https://www.last.fm/api/auth/?api_key=${account.apiKey}&token=${token}`;
  useScrobbleStore.setState({ lastfm: account, lastfmAuth: { url }, lastError: null });
  openExternal(url);

  const startedAt = Date.now();
  const poll = async () => {
    try {
      const json = await lastfmCall('auth.getSession', { token }, account);
      const session = json?.session;
      if (session?.key) {
        cancelLastfmAuth();
        useScrobbleStore.setState({ lastfm: { ...account, sessionKey: session.key, username: session.name }, lastfmOn: true });
        void flushOutbox();
        return;
      }
    } catch (err) {
      const code = (err as any)?.code;
      if (code !== 14 && !(err instanceof ServiceError && !err.fatal)) {
        cancelLastfmAuth();
        noteError('lastfm', err);
        return;
      }
    }
    if (Date.now() - startedAt > 10 * 60_000) {
      cancelLastfmAuth();
      useScrobbleStore.setState({ lastError: { service: 'lastfm', message: 'Sign-in timed out. Try connecting again.' } });
      return;
    }
    authPoll = window.setTimeout(poll, 3000);
  };
  authPoll = window.setTimeout(poll, 3000);
}

export function reopenLastfmAuth(): void {
  const url = useScrobbleStore.getState().lastfmAuth?.url;
  if (url) openExternal(url);
}

export function cancelLastfmAuth(): void {
  if (authPoll !== null) window.clearTimeout(authPoll);
  authPoll = null;
  useScrobbleStore.setState({ lastfmAuth: null });
}

export function disconnect(service: ScrobbleService): void {
  if (service === 'lastfm') {
    cancelLastfmAuth();
    useScrobbleStore.setState({ lastfm: null });
  } else {
    useScrobbleStore.setState({ listenbrainz: null });
  }
  // Nothing more can go to that service.
  outbox.forEach((e) => (e[service] = false));
  saveOutbox();
}

export function setScrobbling(service: ScrobbleService, on: boolean): void {
  useScrobbleStore.setState(service === 'lastfm' ? { lastfmOn: on } : { listenbrainzOn: on });
  if (on) void flushOutbox();
}

export function openLink(url: string): void {
  openExternal(url);
}
