/**
 * Year in review: the year's listening as a short run of full-screen cards,
 * from the plays kept on this device. Cards move on by themselves (hold or
 * Space to pause, arrows to move); the last one can be saved as an image.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { handleArtworkError, sizedArtwork } from '../../api/artworkService';
import { useModalFocus } from '../../hooks/useModalFocus';
import { playsBetween } from '../../stats/playArchive';
import { buildYearReview, type Ranked, type YearReview } from '../../stats/yearReview';
import { useSettingsStore } from '../../store/settingsStore';
import { useTasteStore } from '../../store/tasteStore';
import { currentThemeTokens } from '../../theme/themeEngine';
import { ensureStyles } from '../player/base/ensureStyles';

const CARD_MS = 7000;
/** Fewer plays than this doesn't make a story. */
const ENOUGH = 10;

const CSS = `
.oty { position: fixed; inset: 0; z-index: 12000; padding-top: var(--titlebar-h, 0px); display: flex; flex-direction: column; background: var(--bg); color: var(--fg); transition: background-color 500ms ease, color 500ms ease; animation: m3BackdropFade 240ms ease both; user-select: none; }
.oty-top { display: flex; align-items: center; gap: 14px; padding: 18px 24px 0; z-index: 2; }
.oty-segs { flex: 1; display: flex; gap: 6px; }
.oty-seg { flex: 1; height: 4px; border: 0; padding: 0; border-radius: 2px; overflow: hidden; background: color-mix(in srgb, var(--fg) 24%, transparent); cursor: pointer; position: relative; }
.oty-seg::before { content: ''; position: absolute; inset: -10px 0; }
.oty-seg i { display: block; height: 100%; background: var(--fg); transform-origin: left; }
.oty-icon { width: 42px; height: 42px; border: 0; border-radius: 21px; background: color-mix(in srgb, var(--fg) 12%, transparent); color: inherit; cursor: pointer; display: grid; place-items: center; }
.oty-body { flex: 1; min-height: 0; display: grid; place-items: center; padding: 12px clamp(24px, 7vw, 110px) 40px; overflow: hidden; }
.oty-card { width: min(1080px, 100%); display: flex; flex-direction: column; gap: clamp(14px, 3vh, 30px); max-height: 100%; }
.oty-card[data-split='true'] { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); align-items: center; gap: clamp(24px, 5vw, 80px); }
@media (max-width: 820px) { .oty-card[data-split='true'] { grid-template-columns: 1fr; } }
.oty-card > * { animation: otyRise 640ms var(--m3-spring-spatial-default, cubic-bezier(0.2, 0.9, 0.3, 1)) both; }
.oty-card > :nth-child(2) { animation-delay: 120ms; }
.oty-card > :nth-child(3) { animation-delay: 240ms; }
@keyframes otyRise { from { opacity: 0; transform: translateY(34px); } }
.oty h2 { margin: 0; font-size: clamp(22px, 3vw, 34px); font-weight: 700; line-height: 1.2; text-wrap: balance; }
.oty-num { font-family: var(--font-display); font-weight: 900; font-size: clamp(84px, 19vw, 260px); line-height: 1; padding-bottom: 0.06em; letter-spacing: -0.05em; font-variant-numeric: tabular-nums; }
.oty-name { font-family: var(--font-display); font-weight: 900; font-size: clamp(40px, 7vw, 96px); line-height: 0.98; letter-spacing: -0.035em; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; padding-bottom: 0.08em; }
.oty-p { margin: 0; font-size: clamp(16px, 1.6vw, 20px); line-height: 1.5; opacity: 0.85; max-width: 46ch; }
.oty-art { width: min(100%, 52vh); aspect-ratio: 1; object-fit: cover; border-radius: 36px; justify-self: center; box-shadow: 0 30px 70px rgba(0,0,0,0.3); }
.oty-art[data-round='true'] { border-radius: 50%; }
.oty-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }
.oty-list li { display: grid; grid-template-columns: 1.4em 54px minmax(0, 1fr) auto; gap: 16px; align-items: center; font-size: 17px; }
.oty-list b { font-size: 24px; font-weight: 900; font-variant-numeric: tabular-nums; }
.oty-list img { width: 54px; height: 54px; border-radius: 13px; object-fit: cover; }
.oty-list div { min-width: 0; }
.oty-list div * { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.oty-list small { font-size: 14px; opacity: 0.75; }
.oty-bars { display: flex; align-items: flex-end; gap: clamp(4px, 1vw, 14px); height: min(38vh, 340px); }
.oty-bars > div { flex: 1; height: 100%; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 8px; font-size: 13px; font-weight: 700; }
.oty-bars i { width: 100%; border-radius: 12px; background: color-mix(in srgb, var(--fg) 30%, transparent); transform-origin: bottom; animation: otyGrow 900ms var(--m3-spring-spatial-default, ease) both; }
.oty-bars [data-top='true'] i { background: var(--fg); }
@keyframes otyGrow { from { transform: scaleY(0); } }
.oty-save { align-self: flex-start; height: 50px; padding: 0 26px; border: 0; border-radius: 25px; background: var(--fg); color: var(--bg); font: 800 15px/1 var(--font-body, inherit); cursor: pointer; }
.oty-share { height: min(66vh, 640px); aspect-ratio: 4 / 5; border-radius: 28px; justify-self: center; box-shadow: 0 30px 70px rgba(0,0,0,0.3); max-width: 100%; }
.oty :focus-visible { outline-color: var(--fg) !important; }
@media (prefers-reduced-motion: reduce) { .oty-card > *, .oty-bars i { animation: none; } }
`;

const n = (x: number) => Math.round(x).toLocaleString();
const plural = (x: number, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;
const day = (d: Date) => d.toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
const month = (i: number, style: 'long' | 'narrow') => new Date(2024, i, 1).toLocaleDateString(undefined, { month: style });
function hourName(h: number): string {
  return new Date(2024, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' });
}

const CountUp: React.FC<{ to: number; still: boolean }> = ({ to, still }) => {
  const [v, setV] = useState(still ? to : 0);
  useEffect(() => {
    if (still) return setV(to);
    let raf = 0;
    const t0 = performance.now();
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / 1300);
      setV(to * (1 - (1 - p) ** 4));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to, still]);
  return <>{n(v)}</>;
};

const TopList: React.FC<{ items: Ranked[]; round?: boolean }> = ({ items, round }) => (
  <ol className="oty-list">
    {items.map((r, i) => (
      <li key={r.key}>
        <b>{i + 1}</b>
        <img src={sizedArtwork(r.image, 120)} alt="" style={round ? { borderRadius: '50%' } : undefined} referrerPolicy="no-referrer" onError={handleArtworkError} />
        <div>
          <strong>{r.title}</strong>
          {r.sub && <small>{r.sub}</small>}
        </div>
        <small>{plural(r.plays, 'play')}</small>
      </li>
    ))}
  </ol>
);

const Art: React.FC<{ src?: string; round?: boolean }> = ({ src, round }) => (
  <img className="oty-art" data-round={round} data-keep-round={round || undefined} src={sizedArtwork(src, 720)} alt="" referrerPolicy="no-referrer" onError={handleArtworkError} />
);

function loadImage(src?: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = sizedArtwork(src, 544);
  });
}

/** The shareable summary, 1080 × 1350. */
async function drawSummary(canvas: HTMLCanvasElement, r: YearReview): Promise<void> {
  const t = currentThemeTokens();
  const bg = t['--md-sys-color-primary-container'] || '#d6e3ff';
  const fg = t['--md-sys-color-on-primary-container'] || '#001b3d';
  const css = getComputedStyle(document.documentElement);
  const display = css.getPropertyValue('--font-display').trim() || 'sans-serif';
  const body = getComputedStyle(document.body).fontFamily;
  const cover = await loadImage(r.topSongs[0]?.image);
  canvas.width = 1080;
  canvas.height = 1350;
  const c = canvas.getContext('2d')!;
  const text = (s: string, x: number, y: number, font: string, max: number, alpha = 1) => {
    c.font = font;
    c.globalAlpha = alpha;
    let out = s;
    while (out.length > 1 && c.measureText(out).width > max) out = `${out.replace(/…$/, '').slice(0, -1).trimEnd()}…`;
    c.fillText(out, x, y);
    c.globalAlpha = 1;
  };
  c.fillStyle = bg;
  c.fillRect(0, 0, 1080, 1350);
  c.fillStyle = fg;
  c.textBaseline = 'alphabetic';
  text(`My ${r.year} in music`, 72, 140, `800 54px ${body}`, 940);
  if (cover) {
    c.save();
    c.beginPath();
    c.roundRect(72, 196, 420, 420, 48);
    c.clip();
    c.drawImage(cover, 72, 196, 420, 420);
    c.restore();
  }
  const x = cover ? 540 : 72;
  text(n(r.minutes), x, 390, `900 ${r.minutes >= 100000 ? 128 : 158}px ${display}`, 1010 - x);
  text('minutes', x, 470, `700 42px ${body}`, 1010 - x, 0.8);
  text(`${plural(r.songs, 'song')}, ${plural(r.artists, 'artist')}`, x, 570, `600 34px ${body}`, 1010 - x, 0.8);
  const column = (title: string, items: Ranked[], left: number) => {
    text(title, left, 730, `700 32px ${body}`, 440, 0.7);
    items.forEach((it, i) => text(`${i + 1}  ${it.title}`, left, 800 + i * 74, `800 40px ${body}`, 440));
  };
  column('Top artists', r.topArtists, 72);
  column('Top songs', r.topSongs, 568);
  text('OurTube', 72, 1270, `800 34px ${body}`, 400, 0.7);
}

const Summary: React.FC<{ review: YearReview }> = ({ review }) => {
  const ref = useRef<HTMLCanvasElement>(null);
  const [note, setNote] = useState('');
  useEffect(() => {
    if (ref.current) void drawSummary(ref.current, review);
  }, [review]);
  const save = () => {
    ref.current?.toBlob((blob) => {
      if (!blob) return setNote('Couldn’t make the image.');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `my-${review.year}-in-music.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      setNote('Saved to your downloads.');
    }, 'image/png');
  };
  return (
    <div className="oty-card" data-split="true">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
        <div className="oty-name">That was {review.year}</div>
        <p className="oty-p">Everything here was counted on this device. Nothing was uploaded.</p>
        <button type="button" className="oty-save" onClick={save}>Save image</button>
        <p className="oty-p" role="status" style={{ minHeight: '1.5em' }}>{note}</p>
      </div>
      <canvas ref={ref} className="oty-share" role="img" aria-label={`Summary of ${review.year}: ${n(review.minutes)} minutes`} />
    </div>
  );
};

interface Card {
  id: string;
  tone: 'primary' | 'secondary' | 'tertiary' | 'primary-container' | 'secondary-container' | 'tertiary-container';
  view: React.ReactNode;
  last?: boolean;
}

function cardsFor(r: YearReview, still: boolean): Card[] {
  const cards: Card[] = [];
  const hours = r.minutes / 60;
  cards.push({
    id: 'minutes', tone: 'primary-container',
    view: (
      <div className="oty-card">
        <h2>In {r.year} you listened for</h2>
        <div className="oty-num"><CountUp to={r.minutes} still={still} /></div>
        <h2>
          minutes{hours >= 48 ? `, or ${plural(Math.floor(hours / 24), 'full day')}` : hours >= 2 ? `, or ${plural(Math.floor(hours), 'hour')}` : ''}
        </h2>
      </div>
    )
  });
  if (r.topArtists[0]) {
    cards.push({
      id: 'artist', tone: 'tertiary',
      view: (
        <div className="oty-card" data-split="true">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <h2>Your artist of the year</h2>
            <div className="oty-name">{r.topArtists[0].title}</div>
            <p className="oty-p">{plural(r.topArtists[0].plays, 'play')} over {plural(Math.round(r.topArtists[0].minutes), 'minute')}</p>
          </div>
          <Art src={r.topArtists[0].image} round />
        </div>
      )
    });
  }
  if (r.topArtists.length >= 3) {
    cards.push({
      id: 'artists', tone: 'tertiary-container',
      view: <div className="oty-card"><h2>{plural(r.artists, 'artist')} this year. These led.</h2><TopList items={r.topArtists} round /></div>
    });
  }
  if (r.topSongs[0]) {
    cards.push({
      id: 'song', tone: 'primary',
      view: (
        <div className="oty-card" data-split="true">
          <Art src={r.topSongs[0].image} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <h2>Your most played song</h2>
            <div className="oty-name">{r.topSongs[0].title}</div>
            <p className="oty-p">{r.topSongs[0].sub}, {plural(r.topSongs[0].plays, 'play')}</p>
          </div>
        </div>
      )
    });
  }
  if (r.topSongs.length >= 3) {
    cards.push({
      id: 'songs', tone: 'secondary-container',
      view: <div className="oty-card"><h2>{plural(r.songs, 'different song')}. Your top {r.topSongs.length}.</h2><TopList items={r.topSongs} /></div>
    });
  }
  if (r.onRepeat) {
    cards.push({
      id: 'repeat', tone: 'secondary',
      view: (
        <div className="oty-card" data-split="true">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <h2>On {day(r.onRepeat.date)} you couldn’t let go of</h2>
            <div className="oty-name">{r.onRepeat.song.title}</div>
            <p className="oty-p">You played it {n(r.onRepeat.plays)} times that day.</p>
          </div>
          <Art src={r.onRepeat.song.image} />
        </div>
      )
    });
  }
  if (r.months.filter((m) => m > 0).length >= 2) {
    const max = Math.max(...r.months);
    cards.push({
      id: 'months', tone: 'primary-container',
      view: (
        <div className="oty-card">
          <h2>{month(r.bestMonth, 'long')} was your loudest month, with {plural(Math.round(r.months[r.bestMonth]), 'minute')}</h2>
          <div className="oty-bars" role="img" aria-label={r.months.map((m, i) => `${month(i, 'long')} ${n(m)} minutes`).join(', ')}>
            {r.months.map((m, i) => (
              <div key={i} data-top={i === r.bestMonth}>
                <i style={{ height: `${Math.max(1.5, (m / max) * 90)}%`, animationDelay: `${i * 45}ms` }} />
                {month(i, 'narrow')}
              </div>
            ))}
          </div>
        </div>
      )
    });
  }
  const night = r.peakHour >= 22 || r.peakHour < 4;
  cards.push({
    id: 'clock', tone: 'tertiary-container',
    view: (
      <div className="oty-card">
        <h2>Most of your listening started around {hourName(r.peakHour)}{night ? '. A night owl.' : r.peakHour < 9 ? '. An early start.' : ''}</h2>
        <div className="oty-bars" role="img" aria-label={`Plays by hour, most at ${hourName(r.peakHour)}`} style={{ gap: 5 }}>
          {r.hours.map((h, i) => (
            <div key={i} data-top={i === r.peakHour}>
              <i style={{ height: `${Math.max(1.5, (h / Math.max(...r.hours)) * 90)}%`, borderRadius: 7, animationDelay: `${i * 22}ms` }} />
              {i % 6 === 0 ? hourName(i) : '\u00a0'}
            </div>
          ))}
        </div>
      </div>
    )
  });
  if (r.busiestDay) {
    cards.push({
      id: 'days', tone: 'secondary',
      view: (
        <div className="oty-card">
          <h2>{r.longestStreak >= 3 ? 'Your longest run of days with music' : 'Your biggest day'}</h2>
          <div className="oty-num"><CountUp to={r.longestStreak >= 3 ? r.longestStreak : r.busiestDay.minutes} still={still} /></div>
          <p className="oty-p">
            {r.longestStreak >= 3
              ? `days in a row. Your biggest single day was ${day(r.busiestDay.date)}, with ${plural(r.busiestDay.minutes, 'minute')}.`
              : `minutes on ${day(r.busiestDay.date)}.`}
          </p>
        </div>
      )
    });
  }
  cards.push({ id: 'summary', tone: 'primary-container', last: true, view: <Summary review={r} /> });
  return cards;
}

const REVIEW_MONTHS = [0, 11];
/** The year to look back on: this one, or last year during January. */
export const reviewYear = (now = new Date()): number => (now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear());
export const isReviewSeason = (now = new Date()): boolean => REVIEW_MONTHS.includes(now.getMonth());

export const YearInReview: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  ensureStyles('ot-year', CSS);
  const ref = useModalFocus<HTMLDivElement>();
  const reduce = useSettingsStore((s) => s.reduceMotion) || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [review, setReview] = useState<YearReview | null>(null);
  const [at, setAt] = useState(0);
  const [paused, setPaused] = useState(reduce);
  const bar = useRef<HTMLElement>(null);
  const year = reviewYear();

  useEffect(() => {
    const { activeAccountId, playLog } = useTasteStore.getState();
    let alive = true;
    void playsBetween(activeAccountId, +new Date(year, 0, 1), +new Date(year + 1, 0, 1), playLog).then((p) => alive && setReview(buildYearReview(year, p)));
    return () => {
      alive = false;
    };
  }, [year]);

  const ready = review !== null && review.plays >= ENOUGH;
  const cards = useMemo(() => (ready ? cardsFor(review, reduce) : []), [ready, review, reduce]);
  const card = cards[at];

  // The segment fills by the clock; pausing keeps its place.
  const elapsed = useRef(0);
  useEffect(() => {
    elapsed.current = 0;
    if (bar.current) bar.current.style.transform = 'scaleX(0)';
  }, [at]);
  useEffect(() => {
    if (!card || card.last) {
      if (bar.current) bar.current.style.transform = 'scaleX(1)';
      return;
    }
    if (paused) return;
    let raf = 0;
    let last = performance.now();
    const tick = (t: number) => {
      elapsed.current += Math.min(100, t - last);
      last = t;
      if (bar.current) bar.current.style.transform = `scaleX(${Math.min(1, elapsed.current / CARD_MS)})`;
      if (elapsed.current >= CARD_MS) setAt((i) => Math.min(cards.length - 1, i + 1));
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [card, paused, cards.length]);

  // The title bar sits on this card: match its text colour.
  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty('--titlebar-fg', `var(--md-sys-color-on-${card?.tone ?? 'primary-container'})`);
    return () => void root.removeProperty('--titlebar-fg');
  }, [card]);

  const go = (d: number) => setAt((i) => Math.max(0, Math.min(cards.length - 1, i + d)));
  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowRight') go(1);
    else if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === ' ' && !(e.target as HTMLElement).closest('button')) {
      e.preventDefault();
      setPaused((p) => !p);
    }
  };

  const tone = card?.tone ?? 'primary-container';
  const colours = { '--bg': `var(--md-sys-color-${tone})`, '--fg': `var(--md-sys-color-on-${tone})` } as React.CSSProperties;
  return createPortal(
    <div ref={ref} className="oty" style={colours} role="dialog" aria-modal="true" aria-label={`Your ${year} in music`} onKeyDown={onKeyDown}>
      <div className="oty-top">
        <div className="oty-segs">
          {cards.map((c, i) => (
            <button key={c.id} type="button" className="oty-seg" aria-label={`Card ${i + 1} of ${cards.length}`} aria-current={i === at ? 'step' : undefined} onClick={() => setAt(i)}>
              <i key={i === at ? 'now' : 'else'} ref={i === at ? bar : undefined} style={{ transform: `scaleX(${i < at ? 1 : 0})` }} />
            </button>
          ))}
        </div>
        {ready && (
          <button type="button" className="oty-icon" aria-label={paused ? 'Play' : 'Pause'} onClick={() => setPaused((p) => !p)}>
            <span className="material-symbols-rounded" aria-hidden="true">{paused ? 'play_arrow' : 'pause'}</span>
          </button>
        )}
        <button type="button" className="oty-icon" aria-label="Close" onClick={onClose}>
          <span className="material-symbols-rounded" aria-hidden="true">close</span>
        </button>
      </div>
      <div
        className="oty-body"
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button') || !ready) return;
          go(e.clientX < window.innerWidth / 3 ? -1 : 1);
        }}
      >
        {ready ? (
          <div key={card.id} aria-live="polite" style={{ display: 'contents' }}>{card.view}</div>
        ) : review ? (
          <div className="oty-card">
            <div className="oty-name">Not enough music yet</div>
            <p className="oty-p">
              {review.plays === 0 ? `There are no plays from ${year} on this device.` : `There are ${plural(review.plays, 'play')} from ${year} on this device.`} Play at least {ENOUGH} songs with
              “Save Listening History” on, and your year shows up here.
            </p>
          </div>
        ) : null}
      </div>
    </div>,
    document.body
  );
};
