/** Library → On this PC: songs from the user's own folders. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { handleArtworkError, sizedArtwork } from '../../api/artworkService';
import { PRESSABLE, PRESSABLE_ROW } from '../../design-system/pressable';
import { addMusicFolder, removeMusicFolder, rescanMusic, useLocalLibrary, type LocalSong } from '../../library/localLibrary';
import { formatClock, formatSpan } from '../../playback/durations';
import { usePlayerStore } from '../../store/playerStore';
import { useTasteStore } from '../../store/tasteStore';
import { ExpressiveButton } from '../player/base/ExpressiveButton';
import { ensureStyles } from '../player/base/ensureStyles';

type View = 'songs' | 'albums' | 'artists';
type Sort = 'title' | 'artist' | 'added' | 'length';
interface Group {
  key: string;
  title: string;
  sub: string;
  image: string;
  songs: LocalSong[];
}

const PAGE = 120;

const CSS = `
.otf { display: flex; flex-direction: column; gap: 18px; }
.otf-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.otf-folders { display: flex; flex-wrap: wrap; gap: 8px; }
.otf-folder { display: inline-flex; align-items: center; gap: 8px; height: 36px; padding: 0 6px 0 12px; border-radius: 12px; font-size: 13px; font-weight: 600; background: var(--md-sys-color-surface-container); color: var(--md-sys-color-on-surface); max-width: 340px; }
.otf-folder > span:nth-child(2) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; }
.otf-folder[data-off='true'] { color: var(--md-sys-color-on-surface-variant); }
.otf-folder button { width: 26px; height: 26px; border: 0; border-radius: 13px; background: none; color: inherit; cursor: pointer; display: grid; place-items: center; }
.otf-folder button:hover { background: color-mix(in srgb, currentColor 12%, transparent); }
.otf-pill { height: 38px; padding: 0 16px; border: 0; border-radius: 19px; font: 700 13px/1 var(--font-body, inherit); background: var(--md-sys-color-surface-container); color: var(--md-sys-color-on-surface-variant); cursor: pointer; }
.otf-pill[aria-pressed='true'] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); }
.otf-select { height: 38px; padding: 0 12px; border-radius: 19px; border: 1px solid var(--md-sys-color-outline-variant); background: var(--md-sys-color-surface-container); color: var(--md-sys-color-on-surface); font: 600 13px/1 var(--font-body, inherit); margin-left: auto; }
.otf-row { display: grid; grid-template-columns: 44px minmax(0, 1.4fr) minmax(0, 1fr) 92px 52px 36px; gap: 14px; align-items: center; padding: 6px 12px; border-radius: 14px; cursor: pointer; content-visibility: auto; contain-intrinsic-size: auto 56px; }
.otf-row:hover { background: color-mix(in srgb, var(--md-sys-color-on-surface) 6%, transparent); }
.otf-row[data-current='true'] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); }
.otf-row img { width: 44px; height: 44px; border-radius: 10px; object-fit: cover; background: var(--md-sys-color-surface-container-high); }
.otf-t { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.otf-t > *, .otf-album { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.otf-t strong { font-size: 14.5px; font-weight: 650; }
.otf-t span, .otf-album, .otf-meta { font-size: 13px; color: var(--md-sys-color-on-surface-variant); }
.otf-row[data-current='true'] :is(.otf-t span, .otf-album, .otf-meta) { color: inherit; opacity: 0.8; }
.otf-meta { font-variant-numeric: tabular-nums; text-align: right; }
.otf-like { width: 36px; height: 36px; border: 0; border-radius: 18px; background: none; color: inherit; cursor: pointer; display: grid; place-items: center; }
.otf-like:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
.otf-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(168px, 1fr)); gap: 20px 18px; }
.otf-card { cursor: pointer; display: flex; flex-direction: column; gap: 8px; min-width: 0; content-visibility: auto; contain-intrinsic-size: auto 226px; }
.otf-card img { width: 100%; aspect-ratio: 1; border-radius: 20px; object-fit: cover; background: var(--md-sys-color-surface-container-high); transition: border-radius 260ms var(--m3-spring-spatial-fast); }
.otf-card[data-round='true'] img { border-radius: 50%; }
.otf-card:hover img { border-radius: 30px; }
.otf-empty { display: flex; flex-direction: column; align-items: flex-start; gap: 12px; padding: 36px; border-radius: 28px; background: var(--md-sys-color-surface-container-low); max-width: 620px; }
.otf-empty h2 { margin: 0; font-size: 22px; font-weight: 800; color: var(--md-sys-color-on-surface); }
.otf-empty p { margin: 0; font-size: 14.5px; line-height: 1.55; color: var(--md-sys-color-on-surface-variant); }
.otf-prog { height: 4px; border-radius: 2px; background: var(--md-sys-color-secondary-container); overflow: hidden; }
.otf-prog > div { height: 100%; background: var(--md-sys-color-primary); transition: width 160ms linear; }
@media (max-width: 900px) { .otf-row { grid-template-columns: 44px minmax(0, 1fr) 52px 36px; } .otf-album, .otf-codec { display: none; } }
`;

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const inOrder = (a: LocalSong, b: LocalSong) => (a.disc ?? 1) - (b.disc ?? 1) || (a.track ?? 999) - (b.track ?? 999) || collator.compare(a.path, b.path);

function groupBy(songs: LocalSong[], view: View): Group[] {
  const map = new Map<string, LocalSong[]>();
  for (const s of songs) {
    // Compilations share an album artist; without one, the folder keeps two "Greatest Hits" apart.
    const key = view === 'artists' ? (s.albumArtist || s.artist).toLowerCase() : `${s.album ?? ''}|${(s.albumArtist ?? s.path.replace(/[\\/][^\\/]*$/, '')).toLowerCase()}`;
    if (view === 'albums' && !s.album) continue;
    const list = map.get(key);
    if (list) list.push(s);
    else map.set(key, [s]);
  }
  return [...map.entries()]
    .map(([key, list]) => {
      list.sort(view === 'artists' ? (a, b) => collator.compare(a.album ?? '', b.album ?? '') || inOrder(a, b) : inOrder);
      const first = list[0];
      const artists = new Set(list.map((s) => s.artist));
      const by = first.albumArtist || (artists.size > 1 ? 'Various artists' : first.artist);
      const count = `${list.length} ${list.length === 1 ? 'song' : 'songs'}`;
      return {
        key,
        title: view === 'artists' ? first.albumArtist || first.artist : first.album!,
        sub: view === 'artists' ? count : [by, first.year].filter(Boolean).join(' · '),
        image: list.find((s) => s.hasCover)?.metadata.thumbnailUrl ?? '',
        songs: list
      };
    })
    .sort((a, b) => collator.compare(a.title, b.title));
}

export const LocalFilesView: React.FC<{ query: string }> = ({ query }) => {
  ensureStyles('ot-local-files', CSS);
  const { folders, songs, scanning, progress, error, loaded } = useLocalLibrary();
  const [view, setView] = useState<View>('songs');
  const [sort, setSort] = useState<Sort>('title');
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const currentId = usePlayerStore((s) => s.currentTrack?.id);
  const likedTracks = useTasteStore((s) => s.likedTracks);
  const liked = useMemo(() => new Set(likedTracks.map((t) => t.id)), [likedTracks]);
  const more = useRef<HTMLDivElement>(null);

  const found = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return songs;
    return songs.filter((s) => {
      const hay = `${s.title} ${s.artist} ${s.album ?? ''} ${s.albumArtist ?? ''}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [songs, query]);

  const groups = useMemo(() => (view === 'songs' ? [] : groupBy(found, view)), [found, view]);
  const group = groups.find((g) => g.key === open);
  const list = useMemo(() => {
    if (group) return group.songs;
    const by: Record<Sort, (a: LocalSong, b: LocalSong) => number> = {
      title: (a, b) => collator.compare(a.title, b.title),
      artist: (a, b) => collator.compare(a.artist, b.artist) || collator.compare(a.album ?? '', b.album ?? '') || inOrder(a, b),
      added: (a, b) => b.added - a.added || inOrder(a, b),
      length: (a, b) => b.duration - a.duration
    };
    return [...found].sort(by[sort]);
  }, [found, sort, group]);

  const total = view === 'songs' || group ? list.length : groups.length;
  useEffect(() => setShown(PAGE), [view, sort, open, query]);
  useEffect(() => {
    const el = more.current;
    if (!el || shown >= total) return;
    const seen = new IntersectionObserver((e) => e[0].isIntersecting && setShown((n) => n + PAGE), { root: document.getElementById('main-viewport'), rootMargin: '900px' });
    seen.observe(el);
    return () => seen.disconnect();
  }, [shown, total]);

  const play = (tracks: LocalSong[], start = 0, title = 'On this PC') => {
    if (tracks.length) void usePlayerStore.getState().playTrack(tracks[start].metadata, tracks.map((s) => s.metadata), title);
  };
  const shuffle = (tracks: LocalSong[], title?: string) => {
    const mixed = [...tracks];
    for (let i = mixed.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [mixed[i], mixed[j]] = [mixed[j], mixed[i]];
    }
    play(mixed, 0, title);
  };

  const status = (
    <>
      {scanning && (
        <div role="status">
          <p style={{ margin: '0 0 6px', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
            {progress && progress[1] ? `Reading ${progress[0].toLocaleString()} of ${progress[1].toLocaleString()} files…` : 'Looking for music…'}
          </p>
          {progress && progress[1] > 0 && (
            <div className="otf-prog">
              <div style={{ width: `${(progress[0] / progress[1]) * 100}%` }} />
            </div>
          )}
        </div>
      )}
      {error && (
        <p role="alert" style={{ margin: 0, fontSize: 13.5, color: 'var(--md-sys-color-error)' }}>
          Couldn’t read the folder: {error}
        </p>
      )}
    </>
  );

  if (loaded && !folders.length) {
    return (
      <div className="otf-empty">
        <h2>Play the music on this PC</h2>
        <p>
          Pick a folder and OurTube lists the songs in it, with their covers. FLAC, MP3, AAC, Ogg, Opus and WAV work, and FLAC
          and WAV can play bit-perfect. Your files are only read, never changed.
        </p>
        <ExpressiveButton icon="create_new_folder" label="Choose a music folder" text="Choose folder" variant="filled" size={52} width={190} disabled={scanning} onClick={() => void addMusicFolder()} />
        {status}
      </div>
    );
  }

  const seconds = list.reduce((n, s) => n + s.duration, 0);
  return (
    <div className="otf">
      <div className="otf-folders">
        {folders.map((f) => (
          <span key={f.path} className="otf-folder" data-off={!f.available} title={f.path}>
            <span className="material-symbols-rounded" aria-hidden="true" style={{ fontSize: 18 }}>
              {f.available ? 'folder' : 'folder_off'}
            </span>
            <span>
              <bdi>{f.path}</bdi>
            </span>
            {!f.available && <span>Not connected</span>}
            <button type="button" aria-label={`Remove ${f.path} from the library`} title="Remove from the library (files stay on your PC)" disabled={scanning} onClick={() => void removeMusicFolder(f.path)}>
              <span className="material-symbols-rounded" aria-hidden="true" style={{ fontSize: 17 }}>close</span>
            </button>
          </span>
        ))}
        <button type="button" className="otf-pill" disabled={scanning} onClick={() => void addMusicFolder()}>Add folder</button>
        <button type="button" className="otf-pill" disabled={scanning} onClick={() => void rescanMusic()}>Check for changes</button>
      </div>
      {status}

      <div className="otf-bar">
        {group ? (
          <>
            <button type="button" className="otf-pill" onClick={() => setOpen(null)}>
              ← All {view}
            </button>
            <strong style={{ fontSize: 20, fontWeight: 800 }}>{group.title}</strong>
          </>
        ) : (
          (['songs', 'albums', 'artists'] as View[]).map((v) => (
            <button key={v} type="button" className="otf-pill" aria-pressed={view === v} onClick={() => setView(v)}>
              {v[0].toUpperCase() + v.slice(1)}
            </button>
          ))
        )}
        <span className="otf-meta" style={{ textAlign: 'left' }}>
          {total.toLocaleString()} {group || view === 'songs' ? (total === 1 ? 'song' : 'songs') : total === 1 ? view.slice(0, -1) : view}
          {(group || view === 'songs') && seconds > 0 && ` · ${formatSpan(seconds)}`}
        </span>
        {(group || view === 'songs') && list.length > 0 && (
          <>
            <ExpressiveButton icon="play_arrow" label="Play all" variant="filled" size={40} onClick={() => play(list, 0, group?.title)} />
            <ExpressiveButton icon="shuffle" label="Shuffle" variant="tonal" size={40} onClick={() => shuffle(list, group?.title)} />
          </>
        )}
        {view === 'songs' && (
          <select className="otf-select" aria-label="Sort songs" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="title">Title</option>
            <option value="artist">Artist</option>
            <option value="added">Recently added</option>
            <option value="length">Longest first</option>
          </select>
        )}
      </div>

      {loaded && total === 0 && !scanning && (
        <p style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
          {query ? `Nothing here matches “${query}”.` : view === 'albums' ? 'None of these songs have an album tag.' : 'No playable songs in these folders.'}
        </p>
      )}

      {view === 'songs' || group ? (
        <div>
          {list.slice(0, shown).map((s, i) => (
            <div
              key={s.id}
              className="otf-row"
              data-current={s.id === currentId}
              {...PRESSABLE_ROW}
              aria-label={`${s.title}, ${s.artist}`}
              onClick={() => (s.id === currentId ? usePlayerStore.getState().togglePlay() : play(list, i, group?.title))}
            >
              <img src={sizedArtwork(s.metadata.thumbnailUrl, 96)} alt="" loading="lazy" onError={handleArtworkError} />
              <div className="otf-t">
                <strong>{s.title}</strong>
                <span>{s.artist}</span>
              </div>
              <span className="otf-album">{s.album}</span>
              <span className="otf-meta otf-codec">
                {s.codec}
                {s.bitDepth && s.bitDepth > 16 ? ` ${s.bitDepth}-bit` : ''}
              </span>
              <span className="otf-meta">{formatClock(s.duration)}</span>
              <button
                type="button"
                className="otf-like"
                aria-label={`Like ${s.title}`}
                aria-pressed={liked.has(s.id)}
                onClick={(e) => {
                  e.stopPropagation();
                  void useTasteStore.getState().toggleLikeTrack(s.metadata);
                }}
              >
                <span className="material-symbols-rounded" aria-hidden="true" style={{ fontSize: 20, fontVariationSettings: `'FILL' ${liked.has(s.id) ? 1 : 0}` }}>
                  favorite
                </span>
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="otf-grid">
          {groups.slice(0, shown).map((g) => (
            <div key={g.key} className="otf-card" data-round={view === 'artists'} {...PRESSABLE} onClick={() => setOpen(g.key)}>
              <img src={sizedArtwork(g.image, 336)} alt="" loading="lazy" onError={handleArtworkError} />
              <div className="otf-t">
                <strong>{g.title}</strong>
                <span>{g.sub}</span>
              </div>
            </div>
          ))}
        </div>
      )}
      {shown < total && <div ref={more} style={{ height: 1 }} />}
    </div>
  );
};
