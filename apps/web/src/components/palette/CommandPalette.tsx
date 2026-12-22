/**
 * Ctrl+K: one box for everything. Actions, pages, settings and your own library
 * match as you type; songs, artists and albums from YouTube Music follow.
 *
 * Enter runs the highlighted row. On a song, Shift+Enter plays it next instead.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { innertubeService } from '../../api/innertubeService';
import { isAlbumId } from '../../api/albumService';
import { handleArtworkError, sizedArtwork } from '../../api/artworkService';
import { openArtist, openPlaylist } from '../../navigation/router';
import { useLocalLibrary } from '../../library/localLibrary';
import { usePlayerStore } from '../../store/playerStore';
import { useTasteStore } from '../../store/tasteStore';
import type { TrackMetadata } from '../../types';
import { ensureStyles } from '../player/base/ensureStyles';
import { allCommands, matchScore } from './commands';

interface Row {
  id: string;
  title: string;
  sub?: string;
  icon: string;
  image?: string;
  round?: boolean;
  keys?: string;
  track?: TrackMetadata;
  run: () => void;
}
interface Section {
  title: string;
  rows: Row[];
}

const CSS = `
.otk-scrim { position: fixed; inset: 0; z-index: 15000; display: flex; justify-content: center; align-items: flex-start; padding: calc(9vh + var(--titlebar-h, 0px)) 20px 20px; background: rgba(0,0,0,0.45); animation: m3BackdropFade 140ms ease both; }
.otk { width: min(640px, 100%); max-height: 72vh; display: flex; flex-direction: column; border-radius: 28px; overflow: hidden; background: var(--md-sys-color-surface-container-high); color: var(--md-sys-color-on-surface); box-shadow: 0 24px 70px rgba(0,0,0,0.45); animation: otkIn 220ms var(--m3-spring-spatial-fast) both; }
@keyframes otkIn { from { opacity: 0; transform: translateY(-10px) scale(0.98); } }
.otk-top { display: flex; align-items: center; gap: 12px; padding: 0 20px; height: 60px; flex: none; border-bottom: 1px solid var(--md-sys-color-outline-variant); }
.otk-top input { flex: 1; min-width: 0; height: 100%; border: 0; outline: none; background: none; color: inherit; font: 500 17px/1.2 var(--font-body, inherit); }
.otk-top input::placeholder { color: var(--md-sys-color-on-surface-variant); }
.otk-list { overflow-y: auto; padding: 8px; scrollbar-width: thin; overscroll-behavior: contain; }
.otk-h { padding: 10px 12px 6px; font-size: 12px; font-weight: 700; color: var(--md-sys-color-on-surface-variant); }
.otk-row { display: flex; align-items: center; gap: 14px; padding: 7px 12px; min-height: 44px; border-radius: 16px; cursor: pointer; box-sizing: border-box; }
.otk-row[aria-selected='true'] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); }
.otk-pic { width: 36px; height: 36px; flex: none; border-radius: 9px; object-fit: cover; display: grid; place-items: center; }
.otk-pic[data-round='true'] { border-radius: 50%; }
.otk-t { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.otk-t span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.otk-t span:first-child { font-size: 14.5px; font-weight: 600; }
.otk-t span + span { font-size: 12.5px; opacity: 0.75; }
.otk kbd { flex: none; font: 700 11.5px/1 var(--font-body, inherit); padding: 5px 7px; border-radius: 7px; background: color-mix(in srgb, currentColor 10%, transparent); }
.otk-note { padding: 22px 16px; text-align: center; font-size: 14px; color: var(--md-sys-color-on-surface-variant); }
.otk-foot { display: flex; gap: 18px; padding: 10px 20px; flex: none; border-top: 1px solid var(--md-sys-color-outline-variant); font-size: 12px; color: var(--md-sys-color-on-surface-variant); }
.otk-foot span { display: inline-flex; align-items: center; gap: 6px; }
@media (max-width: 560px) { .otk-foot { display: none; } }
`;

const isArtist = (id: string) => id.startsWith('UC') || id.startsWith('artist_');

function songRow(t: TrackMetadata, prefix: string): Row {
  return {
    id: `${prefix}-${t.id}`,
    title: t.title,
    sub: t.artist,
    icon: 'music_note',
    image: t.thumbnailUrl,
    track: t,
    run: () => void usePlayerStore.getState().playTrack(t)
  };
}

function onlineRow(t: TrackMetadata): Row {
  const p = usePlayerStore.getState();
  if (isArtist(t.id)) {
    return { id: `yt-${t.id}`, title: t.title, sub: 'Artist', icon: 'person', image: t.thumbnailUrl, round: true, run: () => { p.setExpanded(false); openArtist({ id: t.id, name: t.title, imageUrl: t.thumbnailUrl }); } };
  }
  if (t.id.startsWith('playlist_')) {
    return { id: `yt-${t.id}`, title: t.title, sub: `${isAlbumId(t.id) ? 'Album' : 'Playlist'}${t.artist ? ` · ${t.artist}` : ''}`, icon: 'album', image: t.thumbnailUrl, run: () => { p.setExpanded(false); openPlaylist({ id: t.id, title: t.title, subtitle: t.artist, imageUrl: t.thumbnailUrl }); } };
  }
  return songRow(t, 'yt');
}

export const CommandPalette: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  ensureStyles('ot-palette', CSS);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [online, setOnline] = useState<{ query: string; rows: Row[]; failed?: boolean }>({ query: '', rows: [] });
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const q = query.trim();
  const commands = useMemo(allCommands, []);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    return () => {
      // Give the keyboard back, unless the command moved it somewhere itself.
      if (document.activeElement === document.body || document.activeElement === null) before?.focus?.({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (q.length < 2) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      innertubeService
        .search(q)
        .then((r) => alive && setOnline({ query: q, rows: r.slice(0, 8).map(onlineRow) }))
        .catch(() => alive && setOnline({ query: q, rows: [], failed: true }));
    }, 260);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [q]);

  const sections = useMemo<Section[]>(() => {
    const taste = useTasteStore.getState();
    const songs = new Map<string, TrackMetadata>();
    const played = taste.history.map(({ trackId, title, artist, artistId, album, duration, thumbnailUrl, highResThumbnailUrl }) => ({
      id: trackId, title, artist, artistId, album, duration: duration ?? 0, thumbnailUrl: thumbnailUrl ?? '', highResThumbnailUrl
    }));
    for (const t of [...played, ...taste.likedTracks]) {
      if (t?.id && t.title && !songs.has(t.id)) songs.set(t.id, t);
    }
    if (!q) {
      const first = ['toggle', 'next', 'like', 'lyrics', 'queue', 'shuffle', 'go-library', 'go-settings', 'mini'];
      return [
        { title: 'Quick actions', rows: first.flatMap((id) => commands.filter((c) => c.id === id)).slice(0, 7).map((c) => ({ ...c, sub: c.hint })) },
        { title: 'Played recently', rows: [...songs.values()].slice(0, 5).map((t) => songRow(t, 'recent')) }
      ].filter((s) => s.rows.length);
    }
    const best = <T,>(items: T[], score: (x: T) => number, n: number) =>
      items.map((x) => ({ x, s: score(x) })).filter((e) => e.s > 0).sort((a, b) => b.s - a.s).slice(0, n);

    const actions = best(commands, (c) => matchScore(q, c.title, c.words), 5);
    const playlists: Row[] = [
      ...taste.localPlaylists.map((l) => ({
        id: `local-${l.id}`, title: l.title, sub: `Your playlist · ${l.tracks.length} songs`, icon: 'queue_music', image: l.thumbnailUrl || l.tracks[0]?.thumbnailUrl,
        run: () => { if (l.tracks.length) void usePlayerStore.getState().playTrack(l.tracks[0], l.tracks, l.title); }
      })),
      ...taste.savedPlaylists.map((l) => ({
        id: `saved-${l.id}`, title: l.title, sub: l.subtitle || 'In your library', icon: 'queue_music', image: l.thumbnailUrl,
        run: () => { usePlayerStore.getState().setExpanded(false); openPlaylist({ id: l.id, title: l.title, subtitle: l.subtitle, imageUrl: l.thumbnailUrl }); }
      }))
    ];
    const mine = [
      ...best(playlists, (r) => matchScore(q, r.title), 3).map((e) => ({ s: e.s + 5, x: e.x })),
      ...best([...songs.values()], (t) => matchScore(q, t.title, t.artist), 4).map((e) => ({ s: e.s, x: songRow(e.x, 'mine') }))
    ].sort((a, b) => b.s - a.s).slice(0, 5);
    const files = best(useLocalLibrary.getState().songs, (s) => matchScore(q, s.title, `${s.artist} ${s.album ?? ''}`), 4);
    for (const e of files) if (!mine.some((m) => m.x.track?.id === e.x.id)) mine.push({ s: e.s, x: { ...songRow(e.x.metadata, 'file'), sub: `${e.x.artist} · On this PC` } });
    mine.sort((a, b) => b.s - a.s).splice(6);
    const seen = new Set(mine.map((e) => e.x.track?.id));
    const found = online.query === q ? online.rows.filter((r) => !r.track || !seen.has(r.track.id)) : [];

    const act: Section = { title: 'Actions and settings', rows: actions.map(({ x }) => ({ ...x, sub: x.hint })) };
    const yours: Section = { title: 'Your library', rows: mine.map((e) => e.x) };
    // Whatever matches best leads, so "sleep" shows the timer and a song title shows the song.
    const lead = (actions[0]?.s ?? 0) >= (mine[0]?.s ?? 0) ? [act, yours] : [yours, act];
    return [...lead, { title: 'YouTube Music', rows: found }].filter((s) => s.rows.length);
  }, [q, commands, online]);

  const rows = sections.flatMap((s) => s.rows);
  const current = Math.min(active, rows.length - 1);
  const searching = q.length >= 2 && online.query !== q;

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [current, sections]);

  const run = (row: Row | undefined, playNext = false) => {
    if (!row) return;
    onClose();
    if (playNext && row.track) usePlayerStore.getState().addToQueue(row.track, true);
    else row.run();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (rows.length) setActive((current + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length);
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      run(rows[current], e.shiftKey);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'Tab') {
      e.preventDefault(); // the box is the only stop; arrows move through the list
    }
  };

  let n = -1;
  return createPortal(
    <div className="otk-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={boxRef} className="otk" role="dialog" aria-modal="true" aria-label="Search and commands" onKeyDown={onKeyDown}>
        <div className="otk-top">
          <span className="material-symbols-rounded" aria-hidden="true">search</span>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Songs, artists, settings, actions"
            role="combobox"
            aria-expanded="true"
            aria-controls="otk-list"
            aria-activedescendant={rows.length ? `otk-${current}` : undefined}
            aria-label="Search songs, artists, settings and actions"
            spellCheck={false}
            autoComplete="off"
          />
        </div>
        <div ref={listRef} className="otk-list" id="otk-list" role="listbox" aria-label="Results">
          {sections.map((s) => (
            <div key={s.title} role="group" aria-label={s.title}>
              <div className="otk-h" aria-hidden="true">{s.title}</div>
              {s.rows.map((r) => {
                const i = ++n;
                return (
                  <div
                    key={r.id}
                    id={`otk-${i}`}
                    className="otk-row"
                    role="option"
                    aria-selected={i === current}
                    onMouseMove={() => i !== current && setActive(i)}
                    onClick={(e) => run(r, e.shiftKey)}
                  >
                    {r.image ? (
                      <img className="otk-pic" data-round={r.round} src={sizedArtwork(r.image, 96)} alt="" referrerPolicy="no-referrer" onError={handleArtworkError} />
                    ) : (
                      <span className="otk-pic material-symbols-rounded" aria-hidden="true">{r.icon}</span>
                    )}
                    <span className="otk-t">
                      <span>{r.title}</span>
                      {r.sub && <span>{r.sub}</span>}
                    </span>
                    {r.keys && <kbd>{r.keys}</kbd>}
                  </div>
                );
              })}
            </div>
          ))}
          <div role="status">
            {searching ? (
              <div className="otk-note">Searching YouTube Music…</div>
            ) : q && online.failed && online.query === q ? (
              <div className="otk-note">Couldn’t reach YouTube Music. Your library and actions still work.</div>
            ) : q && !rows.length ? (
              <div className="otk-note">Nothing found for “{q}”</div>
            ) : null}
          </div>
        </div>
        <div className="otk-foot">
          <span><kbd>↑ ↓</kbd> Move</span>
          <span><kbd>Enter</kbd> Open or play</span>
          <span><kbd>Shift Enter</kbd> Play next</span>
        </div>
      </div>
    </div>,
    document.body
  );
};
