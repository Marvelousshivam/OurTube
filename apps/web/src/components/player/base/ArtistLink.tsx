/** The artist's name in a player style; opens their page. */
import React from 'react';
import type { TrackMetadata } from '../../../types';
import { openArtist } from '../../../navigation/router';
import { usePlayerStore } from '../../../store/playerStore';
import { ensureStyles } from './ensureStyles';

const CSS = `
.ot-al { border: 0; background: none; padding: 0; margin: 0; font: inherit; color: inherit; letter-spacing: inherit; text-align: inherit; cursor: pointer; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: inherit; }
.ot-al:hover { text-decoration: underline; text-underline-offset: 3px; }
`;

export const ArtistLink: React.FC<{ track: TrackMetadata }> = ({ track }) => {
  ensureStyles('ot-artist-link', CSS);
  if (!track.artist) return null;
  return (
    <button
      type="button"
      className="ot-al"
      title={`Go to ${track.artist}`}
      onClick={(e) => {
        e.stopPropagation();
        usePlayerStore.getState().setExpanded(false);
        openArtist({ id: track.artistId, name: track.artist });
      }}
    >
      {track.artist}
    </button>
  );
};
