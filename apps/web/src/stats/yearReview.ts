/** The numbers behind Year in review, from a year of plays. */
import { playLength } from '../playback/durations';
import type { ArchivedPlay } from './playArchive';

export interface Ranked {
  key: string;
  title: string;
  sub?: string;
  image?: string;
  plays: number;
  minutes: number;
}
export interface YearReview {
  year: number;
  plays: number;
  minutes: number;
  songs: number;
  artists: number;
  topSongs: Ranked[];
  topArtists: Ranked[];
  topAlbum?: Ranked;
  /** Minutes per month, January first. */
  months: number[];
  bestMonth: number;
  /** Plays by hour of the day. */
  hours: number[];
  peakHour: number;
  busiestDay?: { date: Date; minutes: number; plays: number };
  longestStreak: number;
  first?: ArchivedPlay;
  /** Most times one song was played on one day. */
  onRepeat?: { song: Ranked; plays: number; date: Date };
}

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const firstArtist = (a: string) => a.replace(/\s*-\s*Topic$/i, '').split(/\s*(?:,|&|•| feat\.? | ft\.? )\s*/i)[0].trim() || a;

function rank(plays: ArchivedPlay[], key: (p: ArchivedPlay) => string | null, make: (p: ArchivedPlay) => Pick<Ranked, 'title' | 'sub' | 'image'>): Ranked[] {
  const map = new Map<string, Ranked>();
  for (const p of plays) {
    const k = key(p);
    if (!k) continue;
    const r = map.get(k) ?? { key: k, ...make(p), plays: 0, minutes: 0 };
    r.plays++;
    r.minutes += playLength(p) / 60;
    r.image ||= p.image;
    map.set(k, r);
  }
  return [...map.values()].sort((a, b) => b.plays - a.plays || b.minutes - a.minutes);
}

export function buildYearReview(year: number, plays: ArchivedPlay[]): YearReview {
  const months = Array<number>(12).fill(0);
  const hours = Array<number>(24).fill(0);
  const days = new Map<string, { date: Date; minutes: number; plays: number; songs: Map<string, number> }>();
  for (const p of plays) {
    const d = new Date(p.at);
    months[d.getMonth()] += playLength(p) / 60;
    hours[d.getHours()]++;
    const day = days.get(dayKey(d)) ?? { date: d, minutes: 0, plays: 0, songs: new Map() };
    day.minutes += playLength(p) / 60;
    day.plays++;
    day.songs.set(p.trackId, (day.songs.get(p.trackId) ?? 0) + 1);
    days.set(dayKey(d), day);
  }

  // Walk the calendar rather than add 24 h, so clock changes don't break a streak.
  let longestStreak = 0;
  let run = 0;
  for (const d = new Date(year, 0, 1); d.getFullYear() === year; d.setDate(d.getDate() + 1)) {
    run = days.has(dayKey(d)) ? run + 1 : 0;
    longestStreak = Math.max(longestStreak, run);
  }

  const songs = rank(plays, (p) => p.trackId, (p) => ({ title: p.title, sub: p.artist.replace(/\s*-\s*Topic$/i, ''), image: p.image }));
  const artists = rank(plays, (p) => firstArtist(p.artist).toLowerCase(), (p) => ({ title: firstArtist(p.artist), image: p.image }));
  const albums = rank(
    plays,
    (p) => (p.album && p.album !== p.title ? `${p.album}|${firstArtist(p.artist)}`.toLowerCase() : null),
    (p) => ({ title: p.album!, sub: firstArtist(p.artist), image: p.image })
  );

  const busiest = [...days.values()].sort((a, b) => b.minutes - a.minutes)[0];
  let onRepeat: YearReview['onRepeat'];
  for (const day of days.values()) {
    for (const [id, n] of day.songs) {
      if (n >= 3 && n > (onRepeat?.plays ?? 0)) onRepeat = { song: songs.find((s) => s.key === id)!, plays: n, date: day.date };
    }
  }

  return {
    year,
    plays: plays.length,
    minutes: Math.round(plays.reduce((n, p) => n + playLength(p) / 60, 0)),
    songs: songs.length,
    artists: artists.length,
    topSongs: songs.slice(0, 5),
    topArtists: artists.slice(0, 5),
    topAlbum: albums[0]?.plays >= 3 ? albums[0] : undefined,
    months,
    bestMonth: months.indexOf(Math.max(...months)),
    hours,
    peakHour: hours.indexOf(Math.max(...hours)),
    busiestDay: busiest && { date: busiest.date, minutes: Math.round(busiest.minutes), plays: busiest.plays },
    longestStreak,
    first: plays[0],
    onRepeat
  };
}
