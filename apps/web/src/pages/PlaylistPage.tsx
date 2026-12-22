import React, { useEffect, useState } from 'react';
import { TrackMetadata } from '../types';
import { innertubeService } from '../api/innertubeService';
import { usePlayerStore } from '../store/playerStore';
import { useTasteStore } from '../store/tasteStore';
import { sizedArtwork, handleArtworkError, FALLBACK_ARTWORK_DATA_URI } from '../api/artworkService';
import {
  COLOR_TOKENS,
  DSButton,
  DSIconButton,
  DSTrackRow,
  M3LoadingIndicator
} from '../design-system';

export interface PlaylistPageProps {
  playlist: {
    id: string;
    title: string;
    subtitle?: string;
    imageUrl?: string;
    author?: string;
    itemCount?: number;
  };
  onBack: () => void;
  onOpenArtist?: (artist: { id?: string; name: string; imageUrl?: string }) => void;
}

export const PlaylistPage: React.FC<PlaylistPageProps> = ({ playlist, onBack, onOpenArtist }) => {
  const [tracks, setTracks] = useState<TrackMetadata[]>([]);
  const [loading, setLoading] = useState(true);

  const { playTrack, currentTrack, isPlaying } = usePlayerStore();
  const { isLiked, toggleLikeTrack, isPlaylistSaved, toggleSavePlaylist } = useTasteStore();
  const isSaved = isPlaylistSaved(playlist.id);

  useEffect(() => {
    let isCurrent = true;
    setLoading(true);

    innertubeService
      .resolvePlaylistTracks(playlist.id)
      .then((items) => {
        if (!isCurrent) return;
        setTracks(items);
        setLoading(false);
      })
      .catch((err) => {
        console.warn('[Koda Playlist] Failed to resolve tracks:', err);
        if (isCurrent) setLoading(false);
      });

    return () => {
      isCurrent = false;
    };
  }, [playlist.id]);

  const handlePlayAll = () => {
    if (tracks.length > 0) {
      playTrack(tracks[0], tracks, playlist.title);
    }
  };

  const handleShuffle = () => {
    if (tracks.length > 0) {
      const shuffled = [...tracks].sort(() => Math.random() - 0.5);
      playTrack(shuffled[0], shuffled, playlist.title);
    }
  };

  const rawCoverUrl =
    playlist.imageUrl ||
    (tracks.length > 0 ? tracks[0].thumbnailUrl : FALLBACK_ARTWORK_DATA_URI);
  const coverUrl = sizedArtwork(rawCoverUrl, 544);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        minHeight: '100%',
        paddingBottom: '120px',
        color: COLOR_TOKENS.onSurface,
        position: 'relative'
      }}
    >
      {/* Cover-Led Hero Section (Koda PlaylistPageStyle) */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(220px, 280px) 1fr',
          gap: '32px',
          alignItems: 'flex-end',
          padding: '24px',
          borderRadius: '28px',
          backgroundColor: COLOR_TOKENS.primaryContainer,
          color: COLOR_TOKENS.onPrimaryContainer,
          marginBottom: '32px',
          position: 'relative',
          overflow: 'hidden',
          boxShadow: '0 8px 32px rgba(0,0,0,0.2)'
        }}
      >
        {/* Artwork */}
        <div
          style={{
            position: 'relative',
            width: '100%',
            aspectRatio: '1/1',
            borderRadius: '20px',
            overflow: 'hidden',
            boxShadow: '0 12px 28px rgba(0,0,0,0.35)',
            backgroundColor: COLOR_TOKENS.surfaceContainerHigh
          }}
        >
          <img
            src={coverUrl}
            alt={playlist.title}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            referrerPolicy="no-referrer"
            onError={(e) => handleArtworkError(e, rawCoverUrl)}
          />
        </div>

        {/* Facts & Title Column */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div>
            <span
              style={{
                fontSize: '12px',
                fontWeight: 800,
                letterSpacing: '0.12em',
                textTransform: 'uppercase',
                opacity: 0.8
              }}
            >
              PLAYLIST
            </span>
            <h1
              style={{
                fontSize: 'clamp(2rem, 3.5vw, 3rem)',
                fontWeight: 800,
                lineHeight: 1.1,
                margin: '6px 0 10px 0',
                letterSpacing: '-0.02em',
                textWrap: 'balance'
              }}
            >
              {playlist.title}
            </h1>
            <p
              style={{
                fontSize: '14px',
                fontWeight: 600,
                opacity: 0.9,
                margin: 0
              }}
            >
              {playlist.author || 'YouTube Music'} • {tracks.length} tracks
            </p>
          </div>

          {/* Action Row */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <DSButton
              variant="filled"
              size="lg"
              icon="play_arrow"
              onClick={handlePlayAll}
              disabled={tracks.length === 0}
            >
              Play All
            </DSButton>

            <DSButton
              variant="tonal"
              size="lg"
              icon="shuffle"
              onClick={handleShuffle}
              disabled={tracks.length === 0}
            >
              Shuffle
            </DSButton>

            <DSIconButton
              icon="favorite"
              variant="tonal"
              size="lg"
              filledIcon={isSaved}
              onClick={() =>
                toggleSavePlaylist({
                  id: playlist.id,
                  title: playlist.title,
                  subtitle: playlist.subtitle || playlist.author || 'YouTube Music',
                  thumbnailUrl: coverUrl,
                  trackCount: tracks.length
                })
              }
              title={isSaved ? 'Remove from Library' : 'Save to Library'}
            />
          </div>
        </div>
      </div>

      {/* Track List Section */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
        {loading && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              minHeight: '260px'
            }}
          >
            <M3LoadingIndicator contained size="lg" message="Loading playlist tracks..." />
          </div>
        )}

        {!loading && tracks.length === 0 && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              height: '200px',
              gap: '8px',
              color: COLOR_TOKENS.onSurfaceVariant
            }}
          >
            <span className="material-symbols-rounded" aria-hidden="true" style={{ fontSize: '36px' }}>
              queue_music
            </span>
            <span>No tracks found in this playlist.</span>
          </div>
        )}

        {!loading &&
          tracks.map((track, idx) => {
            const isTrackPlaying = currentTrack?.id === track.id && isPlaying;
            const liked = isLiked(track.id);
            return (
              <DSTrackRow
                key={`${track.id}-${idx}`}
                style={{
                  animation: `m3CardCascade 320ms var(--m3-ease-emphasized-decelerate) ${Math.min(idx * 25, 300)}ms both`
                }}
                rank={idx + 1}
                title={track.title}
                artist={track.artist}
                album={track.album}
                trackId={track.id}
                duration={track.duration}
                imageUrl={track.thumbnailUrl}
                isPlaying={isTrackPlaying}
                isLiked={liked}
                onPlay={() => playTrack(track, tracks, playlist.title)}
                onToggleLike={() => toggleLikeTrack(track)}
                onArtistClick={() => onOpenArtist?.({ name: track.artist })}
              />
            );
          })}
      </div>
    </div>
  );
};
