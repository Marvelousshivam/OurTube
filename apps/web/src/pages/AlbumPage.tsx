/**
 * Album page: cover, kind, artist, year, song count and total length, the
 * tracklist with real lengths, the description, other versions of the album
 * and more by the artist.
 */
import React, { useEffect, useState } from 'react';
import { getAlbum, type AlbumCard, type AlbumDetails } from '../api/albumService';
import { sizedArtwork, handleArtworkError } from '../api/artworkService';
import { usePlayerStore } from '../store/playerStore';
import { useTasteStore } from '../store/tasteStore';
import { formatClock, formatSpan } from '../playback/durations';
import { ExpressiveButton } from '../components/player/base/ExpressiveButton';
import { ensureStyles } from '../components/player/base/ensureStyles';
import { M3LoadingIndicator } from '../design-system';

const CSS = `
.ota { display: flex; flex-direction: column; gap: 32px; padding-bottom: 140px; color: var(--md-sys-color-on-surface); }
.ota-hero { display: grid; grid-template-columns: minmax(200px, 280px) 1fr; gap: 32px; align-items: end; }
@media (max-width: 760px) { .ota-hero { grid-template-columns: 1fr; } }
.ota-cover { width: 100%; max-width: 340px; aspect-ratio: 1; border-radius: 28px; overflow: hidden; background: var(--md-sys-color-surface-container-high); box-shadow: 0 18px 44px var(--md-sys-elevation-shadow, rgba(0,0,0,0.35)); }
.ota-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.ota-kind { font-size: 12px; font-weight: 800; letter-spacing: 0.12em; text-transform: uppercase; color: var(--md-sys-color-primary); }
.ota-title { margin: 6px 0 10px; font-family: var(--font-display); font-stretch: var(--font-display-stretch, 100%); font-weight: var(--font-display-weight, 800); font-size: clamp(2rem, 4vw, 3.4rem); line-height: 1.05; letter-spacing: -0.02em; text-wrap: balance; }
.ota-facts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 14px; font-weight: 600; color: var(--md-sys-color-on-surface-variant); }
.ota-artist { border: 0; background: none; padding: 0; font: inherit; font-weight: 800; color: var(--md-sys-color-on-surface); cursor: pointer; }
.ota-artist:hover { text-decoration: underline; }
.ota-actions { display: flex; align-items: center; gap: 10px; margin-top: 18px; flex-wrap: wrap; }
.ota-desc { font-size: 13.5px; line-height: 1.6; color: var(--md-sys-color-on-surface-variant); max-width: 760px; white-space: pre-line; }
.ota-desc[data-open='false'] { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.ota-more { border: 0; background: none; padding: 4px 0; font: inherit; font-size: 13px; font-weight: 800; color: var(--md-sys-color-primary); cursor: pointer; }
.ota-list { display: flex; flex-direction: column; gap: 2px; }
.ota-row { display: grid; grid-template-columns: 40px minmax(0, 1fr) 56px 40px; align-items: center; gap: 12px; padding: 8px 10px; border-radius: 16px; cursor: pointer;
  transition: background-color 150ms ease, border-radius 260ms var(--m3-spring-spatial-fast); }
.ota-row:hover, .ota-row:focus-visible { background: color-mix(in srgb, var(--md-sys-color-on-surface) 6%, transparent); outline: none; }
.ota-row[data-current='true'] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); border-radius: 12px; }
.ota-num { text-align: center; font-size: 14px; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--md-sys-color-on-surface-variant); }
.ota-row[data-current='true'] .ota-num { color: inherit; }
.ota-row .ota-play { display: none; }
.ota-row:hover .ota-num-text { display: none; }
.ota-row:hover .ota-play { display: inline; }
.ota-t { min-width: 0; display: flex; flex-direction: column; }
.ota-name { display: flex; align-items: center; gap: 8px; min-width: 0; }
.ota-t strong { font-size: 14.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ota-t span { font-size: 12.5px; color: var(--md-sys-color-on-surface-variant); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ota-row[data-current='true'] .ota-t span { color: inherit; opacity: 0.8; }
.ota-e { flex: none; font-size: 10px; font-weight: 900; padding: 1px 5px; border-radius: 4px; background: var(--md-sys-color-on-surface-variant); color: var(--md-sys-color-surface); }
.ota-dur { text-align: right; font-size: 13px; font-variant-numeric: tabular-nums; color: var(--md-sys-color-on-surface-variant); }
.ota-like { width: 36px; height: 36px; border: 0; border-radius: 18px; background: transparent; color: inherit; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; opacity: 0.7; }
.ota-like:hover { opacity: 1; background: color-mix(in srgb, var(--md-sys-color-on-surface) 9%, transparent); }
.ota-like[aria-pressed='true'] { opacity: 1; color: var(--md-sys-color-primary); }
.ota-shelf h2 { margin: 0 0 12px; font-size: 20px; font-weight: 800; }
.ota-cards { display: grid; grid-auto-flow: column; grid-auto-columns: 168px; gap: 16px; overflow-x: auto; padding-bottom: 8px; scrollbar-width: thin; }
.ota-card { border: 0; background: none; padding: 0; color: inherit; font: inherit; text-align: left; cursor: pointer; display: flex; flex-direction: column; gap: 8px; }
.ota-card img { width: 168px; height: 168px; border-radius: 20px; object-fit: cover; background: var(--md-sys-color-surface-container-high); transition: border-radius 260ms var(--m3-spring-spatial-fast), transform 260ms var(--m3-spring-spatial-fast); }
.ota-card:hover img { border-radius: 28px; transform: scale(0.97); }
.ota-card strong { font-size: 14px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ota-card span { font-size: 12.5px; color: var(--md-sys-color-on-surface-variant); }
`;

export interface AlbumPageProps {
  album: { id: string; title: string; imageUrl?: string; author?: string };
  onBack: () => void;
  onOpenAlbum: (album: { id: string; title: string; imageUrl?: string; author?: string }) => void;
  onOpenArtist?: (artist: { id?: string; name: string; imageUrl?: string }) => void;
}

const Shelf: React.FC<{ title: string; cards: AlbumCard[]; onOpen: (c: AlbumCard) => void }> = ({ title, cards, onOpen }) =>
  cards.length ? (
    <section className="ota-shelf">
      <h2>{title}</h2>
      <div className="ota-cards">
        {cards.map((c) => (
          <button key={c.id} type="button" className="ota-card" onClick={() => onOpen(c)}>
            <img src={sizedArtwork(c.imageUrl, 336)} alt="" loading="lazy" referrerPolicy="no-referrer" onError={handleArtworkError} />
            <strong>{c.title}</strong>
            <span>{c.subtitle}</span>
          </button>
        ))}
      </div>
    </section>
  ) : null;

export const AlbumPage: React.FC<AlbumPageProps> = ({ album, onOpenAlbum, onOpenArtist }) => {
  ensureStyles('ota-album', CSS);
  const [details, setDetails] = useState<AlbumDetails | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [descOpen, setDescOpen] = useState(false);
  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const { playTrack, addToQueue, togglePlay } = usePlayerStore.getState();
  const { isLiked, toggleLikeTrack, isPlaylistSaved, toggleSavePlaylist } = useTasteStore();

  useEffect(() => {
    let alive = true;
    setState('loading');
    setDetails(null);
    setDescOpen(false);
    getAlbum(album.id)
      .then((d) => {
        if (!alive) return;
        setDetails(d);
        setState(d ? 'ready' : 'error');
      })
      .catch(() => alive && setState('error'));
    return () => {
      alive = false;
    };
  }, [album.id]);

  const title = details?.title || album.title;
  const cover = sizedArtwork(details?.imageUrl || album.imageUrl || '', 720);
  const tracks = details?.tracks ?? [];
  const saved = isPlaylistSaved(album.id);
  const playingHere = tracks.some((t) => t.id === currentTrackId);

  const play = (index: number, shuffle = false) => {
    if (!tracks.length) return;
    const list = shuffle ? [...tracks].sort(() => Math.random() - 0.5) : tracks;
    playTrack(shuffle ? list[0] : list[index], list, title);
  };

  const openCard = (c: AlbumCard) => onOpenAlbum({ id: c.id, title: c.title, imageUrl: c.imageUrl });

  return (
    <div className="ota">
      <div className="ota-hero">
        <div className="ota-cover" data-art-shape>
          {cover && <img src={cover} alt="" referrerPolicy="no-referrer" onError={handleArtworkError} />}
        </div>
        <div>
          <div className="ota-kind">{details?.kind || 'Album'}</div>
          <h1 className="ota-title">{title}</h1>
          <div className="ota-facts">
            {details?.artist &&
              (onOpenArtist ? (
                <button
                  type="button"
                  className="ota-artist"
                  onClick={() => onOpenArtist({ id: details.artistId, name: details.artist })}
                >
                  {details.artist}
                </button>
              ) : (
                <strong>{details.artist}</strong>
              ))}
            {details?.year && <span>· {details.year}</span>}
            {tracks.length > 0 && (
              <span>
                · {tracks.length} {tracks.length === 1 ? 'song' : 'songs'}
              </span>
            )}
            {details && details.totalSeconds > 0 && <span>· {formatSpan(details.totalSeconds)}</span>}
          </div>
          <div className="ota-actions">
            <ExpressiveButton
              icon={playingHere && isPlaying ? 'pause' : 'play_arrow'}
              label={playingHere && isPlaying ? 'Pause' : 'Play album'}
              text={playingHere && isPlaying ? 'Pause' : 'Play'}
              variant="filled"
              size={56}
              width={128}
              selected={playingHere && isPlaying}
              disabled={!tracks.length}
              onClick={() => (playingHere ? togglePlay() : play(0))}
            />
            <ExpressiveButton icon="shuffle" label="Shuffle album" variant="tonal" size={56} disabled={!tracks.length} onClick={() => play(0, true)} />
            <ExpressiveButton
              icon="library_add"
              label={saved ? 'Remove from Library' : 'Save to Library'}
              variant="tonal"
              selected={saved}
              size={56}
              onClick={() =>
                toggleSavePlaylist({
                  id: album.id,
                  title,
                  subtitle: [details?.kind || 'Album', details?.artist, details?.year].filter(Boolean).join(' • '),
                  thumbnailUrl: cover,
                  trackCount: tracks.length
                })
              }
            />
            <ExpressiveButton
              icon="playlist_add"
              label="Add album to queue"
              variant="tonal"
              size={56}
              disabled={!tracks.length}
              onClick={() => tracks.forEach((t) => addToQueue(t))}
            />
          </div>
        </div>
      </div>

      {state === 'loading' && (
        <div style={{ display: 'flex', justifyContent: 'center', padding: '48px 0' }}>
          <M3LoadingIndicator contained size="lg" message="Loading album…" />
        </div>
      )}
      {state === 'error' && (
        <div style={{ textAlign: 'center', padding: '48px 0', color: 'var(--md-sys-color-on-surface-variant)' }}>
          Couldn’t load this album. Check your connection and open it again.
        </div>
      )}

      {tracks.length > 0 && (
        <div className="ota-list" role="list">
          {tracks.map((t, i) => {
            const current = t.id === currentTrackId;
            return (
              <div
                key={`${t.id}-${i}`}
                className="ota-row"
                role="button"
                tabIndex={0}
                data-current={current}
                aria-current={current ? 'true' : undefined}
                onClick={() => (current ? togglePlay() : play(i))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    current ? togglePlay() : play(i);
                  }
                }}
              >
                <span className="ota-num">
                  {current ? (
                    <span className="material-symbols-rounded" aria-hidden="true" style={{ fontSize: '20px' }}>
                      {isPlaying ? 'equalizer' : 'play_arrow'}
                    </span>
                  ) : (
                    <>
                      <span className="ota-num-text">{i + 1}</span>
                      <span className="material-symbols-rounded ota-play" aria-hidden="true" style={{ fontSize: '20px' }}>
                        play_arrow
                      </span>
                    </>
                  )}
                </span>
                <span className="ota-t">
                  <span className="ota-name">
                    <strong>{t.title}</strong>
                    {t.isExplicit && (
                      <span className="ota-e" title="Explicit" aria-label="Explicit">
                        E
                      </span>
                    )}
                  </span>
                  {t.artist && t.artist !== details?.artist && <span>{t.artist}</span>}
                </span>
                <span className="ota-dur">{t.duration ? formatClock(t.duration) : ''}</span>
                <button
                  type="button"
                  className="ota-like"
                  aria-pressed={isLiked(t.id)}
                  aria-label={isLiked(t.id) ? `Unlike ${t.title}` : `Like ${t.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleLikeTrack(t);
                  }}
                >
                  <span className="material-symbols-rounded" aria-hidden="true" style={{ fontSize: '20px', fontVariationSettings: `'FILL' ${isLiked(t.id) ? 1 : 0}` }}>
                    favorite
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}

      {details?.description && (
        <section>
          <div className="ota-desc" data-open={descOpen}>
            {details.description}
          </div>
          <button type="button" className="ota-more" onClick={() => setDescOpen((v) => !v)}>
            {descOpen ? 'Show less' : 'Show more'}
          </button>
        </section>
      )}

      {details && <Shelf title="Other versions" cards={details.otherVersions} onOpen={openCard} />}
      {details && (
        <Shelf title={details.moreByArtistTitle || `More by ${details.artist}`} cards={details.moreByArtist} onOpen={openCard} />
      )}
    </div>
  );
};
