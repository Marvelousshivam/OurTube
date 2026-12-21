/**
 * Album pages from YouTube Music (browse ids starting MPREb).
 *
 * Albums used to open through the playlist view, which asked for "VLMPREb…",
 * an id YouTube doesn't know. This reads the album browse response itself, in
 * both layouts YouTube Music has used: the current two-column one
 * (musicResponsiveHeaderRenderer) and the older single-column one
 * (musicDetailHeaderRenderer). Parsing is defensive: missing parts are left
 * out rather than failing the page.
 */
import { innertubeService } from './innertubeService';
import { sizedArtwork } from './artworkService';
import type { TrackMetadata } from '../types';

export interface AlbumCard {
  /** Id in the app's playlist form ("playlist_MPREb…"), ready to open. */
  id: string;
  title: string;
  subtitle: string;
  imageUrl: string;
}

export interface AlbumDetails {
  browseId: string;
  title: string;
  /** "Album", "EP" or "Single". */
  kind: string;
  artist: string;
  artistId?: string;
  year?: string;
  description?: string;
  imageUrl: string;
  tracks: TrackMetadata[];
  /** Total length in seconds of the tracks whose length is known. */
  totalSeconds: number;
  otherVersions: AlbumCard[];
  moreByArtist: AlbumCard[];
  moreByArtistTitle?: string;
}

/** True for an album id (with or without the app's "playlist_" prefix). */
export function isAlbumId(id: string | null | undefined): boolean {
  return Boolean(id && /^(?:playlist_)?(?:VL)?MPRE/.test(id));
}

export function albumBrowseId(id: string): string {
  return id.replace(/^playlist_/, '').replace(/^VL/, '');
}

function text(node: any): string {
  if (!node) return '';
  if (typeof node === 'string') return node.trim();
  if (node.simpleText) return String(node.simpleText).trim();
  if (Array.isArray(node.runs)) return node.runs.map((r: any) => r?.text ?? '').join('').trim();
  return '';
}

function runs(node: any): any[] {
  return Array.isArray(node?.runs) ? node.runs : [];
}

function bestThumb(...nodes: any[]): string {
  for (const n of nodes) {
    const list = n?.thumbnails;
    if (Array.isArray(list) && list.length) return list[list.length - 1].url || '';
  }
  return '';
}

function parseDuration(s: string): number {
  const parts = s.split(':').map((p) => parseInt(p, 10));
  if (parts.some((p) => Number.isNaN(p))) return 0;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

function artistFromRuns(rs: any[]): { name: string; id?: string } {
  const withLink = rs.find((r) => r?.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('UC'));
  if (withLink) {
    // Join every artist run (collabs) up to the first separator dot.
    const names = rs
      .filter((r) => r?.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('UC'))
      .map((r) => r.text);
    return { name: names.join(' & '), id: withLink.navigationEndpoint.browseEndpoint.browseId };
  }
  const plain = rs.map((r) => r?.text ?? '').join('').split('•')[0]?.trim();
  return { name: plain || '' };
}

function parseCards(shelf: any): AlbumCard[] {
  const out: AlbumCard[] = [];
  for (const item of shelf?.contents ?? []) {
    const r = item?.musicTwoRowItemRenderer;
    if (!r) continue;
    const browseId =
      r.navigationEndpoint?.browseEndpoint?.browseId || r.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId;
    const title = text(r.title);
    if (!browseId || !title) continue;
    out.push({
      id: `playlist_${String(browseId).replace(/^VL/, '')}`,
      title,
      subtitle: text(r.subtitle),
      imageUrl: bestThumb(
        r.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail,
        r.thumbnail?.musicThumbnailRenderer?.thumbnail
      )
    });
  }
  return out;
}

export async function getAlbum(id: string): Promise<AlbumDetails | null> {
  const browseId = albumBrowseId(id);
  const raw = await innertubeService.fetchInnerTubeEndpoint('browse', { browseId });
  const json = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!json) return null;

  // ---- Header
  const twoCol = json?.contents?.twoColumnBrowseResultsRenderer;
  const sections: any[] =
    twoCol?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents ??
    json?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents ??
    [];
  const header =
    sections.find((s) => s?.musicResponsiveHeaderRenderer)?.musicResponsiveHeaderRenderer ??
    json?.header?.musicDetailHeaderRenderer ??
    json?.header?.musicResponsiveHeaderRenderer;
  if (!header) return null;

  const title = text(header.title);
  const subtitleRuns = runs(header.subtitle);
  const subtitle = subtitleRuns.map((r) => r.text).join('');
  const kind = subtitle.split('•')[0]?.trim() || 'Album';
  const year = subtitle.match(/\b(19|20)\d\d\b/)?.[0];
  // Current layout: the artist is the strapline; older: inside the subtitle.
  const artistInfo = artistFromRuns(runs(header.straplineTextOne).length ? runs(header.straplineTextOne) : subtitleRuns.slice(2));
  const imageUrl = bestThumb(
    header.thumbnail?.musicThumbnailRenderer?.thumbnail,
    header.thumbnail?.croppedSquareThumbnailRenderer?.thumbnail
  );
  const description =
    text(header.description?.musicDescriptionShelfRenderer?.description) || text(header.description) || undefined;

  // ---- Tracks and shelves
  const contentSections: any[] =
    twoCol?.secondaryContents?.sectionListRenderer?.contents ?? sections.filter((s) => !s?.musicResponsiveHeaderRenderer);
  const trackShelf = contentSections.find((s) => s?.musicShelfRenderer)?.musicShelfRenderer;
  const tracks: TrackMetadata[] = [];
  let totalSeconds = 0;
  for (const item of trackShelf?.contents ?? []) {
    const r = item?.musicResponsiveListItemRenderer;
    if (!r) continue;
    const col = (i: number) => r.flexColumns?.[i]?.musicResponsiveListItemFlexColumnRenderer?.text;
    const videoId =
      r.playlistItemData?.videoId ||
      col(0)?.runs?.[0]?.navigationEndpoint?.watchEndpoint?.videoId ||
      r.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId;
    const trackTitle = text(col(0));
    if (!videoId || !trackTitle) continue; // greyed-out (unavailable) tracks have no video
    const trackArtist = artistFromRuns(runs(col(1)));
    const durationText = text(r.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text);
    const duration = durationText ? parseDuration(durationText) : 0;
    totalSeconds += duration;
    tracks.push({
      id: videoId,
      title: trackTitle,
      artist: trackArtist.name || artistInfo.name || 'YouTube Music',
      artistId: trackArtist.id || artistInfo.id,
      album: title,
      albumId: browseId,
      duration,
      isExplicit: Boolean(r.badges?.some((b: any) => b?.musicInlineBadgeRenderer?.icon?.iconType === 'MUSIC_EXPLICIT_BADGE')),
      thumbnailUrl: imageUrl,
      highResThumbnailUrl: sizedArtwork(imageUrl, 544)
    });
  }

  let otherVersions: AlbumCard[] = [];
  let moreByArtist: AlbumCard[] = [];
  let moreByArtistTitle: string | undefined;
  for (const s of contentSections) {
    const shelf = s?.musicCarouselShelfRenderer;
    if (!shelf) continue;
    const heading = text(shelf.header?.musicCarouselShelfBasicHeaderRenderer?.title);
    const cards = parseCards(shelf).filter((c) => albumBrowseId(c.id) !== browseId);
    if (/other versions/i.test(heading)) otherVersions = cards;
    else if (!moreByArtist.length) {
      moreByArtist = cards;
      moreByArtistTitle = heading || undefined;
    }
  }

  return {
    browseId,
    title,
    kind,
    artist: artistInfo.name,
    artistId: artistInfo.id,
    year,
    description,
    imageUrl,
    tracks,
    totalSeconds,
    otherVersions,
    moreByArtist,
    moreByArtistTitle
  };
}
