/**
 * The queue: what has played, what's playing, and what comes next, in the
 * order it will really play.
 *
 * Upcoming songs can be dragged into a new order (pointer events rather than
 * HTML drag and drop, which the desktop window intercepts for file drops),
 * moved with Alt+Up / Alt+Down, sent to "play next" or removed, with undo.
 * Lengths come from playback/durations.ts, so placeholder lengths show as
 * blank instead of a fake 3:30.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { usePlayerStore } from '../../store/playerStore';
import { useTasteStore } from '../../store/tasteStore';
import { sizedArtwork, handleArtworkError } from '../../api/artworkService';
import type { QueueEntry } from '../../types';
import { formatClock, formatSpan, knownDuration } from '../../playback/durations';
import { ensureStyles } from '../player/base/ensureStyles';

export interface QueueSheetProps {
  isEmbedded?: boolean;
}

const MOOD_CHIPS = ['All', 'Familiar', 'Popular', 'Discover', 'Deep cuts'];

const CSS = `
.otq { display: flex; flex-direction: column; height: 100%; width: 100%; overflow: hidden; position: relative; color: var(--md-sys-color-on-surface); }
.otq-scroll { flex: 1; overflow-y: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 18px; scrollbar-width: thin; }
.otq-summary { display: flex; align-items: center; gap: 6px; padding: 10px 4px 8px; flex-shrink: 0; }
.otq-summary-text { flex: 1; min-width: 0; font-size: 12.5px; font-weight: 600; color: var(--md-sys-color-on-surface-variant); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.otq-icon {
  width: 36px; height: 36px; border-radius: 18px; border: 0; padding: 0; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
  background: transparent; color: var(--md-sys-color-on-surface-variant);
  transition: background-color 150ms ease, border-radius 260ms var(--m3-spring-spatial-fast), transform 260ms var(--m3-spring-spatial-fast);
}
.otq-icon:hover { background: color-mix(in srgb, var(--md-sys-color-on-surface) 9%, transparent); color: var(--md-sys-color-on-surface); }
.otq-icon:active { transform: scale(0.9); border-radius: 12px; }
.otq-icon:disabled { opacity: 0.35; cursor: default; }
.otq-icon[data-armed='true'] { background: var(--md-sys-color-error-container, #8c1d18); color: var(--md-sys-color-on-error-container, #ffdad6); border-radius: 12px; }
.otq-icon .material-symbols-rounded { font-size: 20px; }
.otq-label { font-size: 11px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: var(--md-sys-color-primary); padding: 0 6px 6px; display: flex; align-items: center; gap: 8px; }
.otq-label small { font-size: 11px; font-weight: 600; letter-spacing: 0; text-transform: none; color: var(--md-sys-color-on-surface-variant); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.otq-list { display: flex; flex-direction: column; gap: 2px; position: relative; }
.otq-row {
  position: relative; display: flex; align-items: center; gap: 10px; padding: 6px 6px 6px 4px; border-radius: 16px;
  cursor: pointer; user-select: none; background: transparent; outline: none;
  transition: transform 300ms var(--m3-spring-spatial-default), background-color 150ms ease, box-shadow 200ms ease, border-radius 260ms var(--m3-spring-spatial-fast);
}
.otq-row:hover, .otq-row:focus-visible { background: color-mix(in srgb, var(--md-sys-color-on-surface) 6%, transparent); }
.otq-row:focus-visible { box-shadow: inset 0 0 0 2px var(--md-sys-color-primary); }
.otq-row[data-dragging='true'] {
  z-index: 5; transition: background-color 150ms ease, box-shadow 200ms ease; cursor: grabbing;
  background: var(--md-sys-color-surface-container-highest); box-shadow: 0 10px 28px rgba(0,0,0,0.35); border-radius: 12px;
}
.otq-row[data-current='true'] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); padding: 8px 10px 8px 8px; }
.otq-row[data-past='true'] { opacity: 0.6; }
.otq-handle { width: 22px; flex: 0 0 22px; display: flex; align-items: center; justify-content: center; color: var(--md-sys-color-outline); cursor: grab; touch-action: none; opacity: 0.5; transition: opacity 150ms ease; }
.otq-row:hover .otq-handle, .otq-row:focus-visible .otq-handle { opacity: 1; }
.otq-handle .material-symbols-rounded { font-size: 18px; }
.otq-art { position: relative; width: 44px; height: 44px; flex: 0 0 44px; border-radius: 10px; overflow: hidden; background: var(--md-sys-color-surface-container-high); }
.otq-art img { width: 100%; height: 100%; object-fit: cover; display: block; }
.otq-eq { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 2px; background: rgba(0,0,0,0.45); }
.otq-eq span { width: 3px; border-radius: 1.5px; background: #fff; height: 6px; }
.otq-eq[data-on='true'] span:nth-child(1) { animation: otqEq1 0.8s ease-in-out infinite; }
.otq-eq[data-on='true'] span:nth-child(2) { animation: otqEq2 0.7s ease-in-out infinite 0.15s; }
.otq-eq[data-on='true'] span:nth-child(3) { animation: otqEq1 0.9s ease-in-out infinite 0.3s; }
@keyframes otqEq1 { 0%, 100% { height: 4px; } 50% { height: 14px; } }
@keyframes otqEq2 { 0%, 100% { height: 12px; } 50% { height: 5px; } }
.otq-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.otq-title { font-size: 13.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.otq-sub { font-size: 12px; color: var(--md-sys-color-on-surface-variant); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: flex; gap: 6px; align-items: center; }
.otq-row[data-current='true'] .otq-sub { color: inherit; opacity: 0.8; }
.otq-badge { font-size: 10px; font-weight: 800; padding: 1px 6px; border-radius: 6px; background: var(--md-sys-color-tertiary-container); color: var(--md-sys-color-on-tertiary-container); flex-shrink: 0; }
.otq-time { font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--md-sys-color-on-surface-variant); min-width: 34px; text-align: right; }
.otq-actions { display: flex; gap: 0; opacity: 0; transition: opacity 150ms ease; }
.otq-row:hover .otq-actions, .otq-row:focus-within .otq-actions { opacity: 1; }
.otq-actions .otq-icon { width: 32px; height: 32px; }
.otq-actions .otq-icon .material-symbols-rounded { font-size: 18px; }
.otq-chips { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; padding: 0 4px 4px; }
.otq-chip { padding: 6px 14px; border-radius: 9999px; border: 1px solid var(--md-sys-color-outline-variant); background: transparent; color: var(--md-sys-color-on-surface); font-size: 12px; font-weight: 600; cursor: pointer; white-space: nowrap; transition: border-radius 260ms var(--m3-spring-spatial-fast), background-color 150ms ease; }
.otq-chip[data-on='true'] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); border-color: transparent; border-radius: 10px; font-weight: 800; }
.otq-switch { width: 44px; height: 26px; border-radius: 13px; border: 2px solid var(--md-sys-color-outline); background: var(--md-sys-color-surface-container-highest); position: relative; cursor: pointer; padding: 0; flex-shrink: 0; transition: background-color 200ms ease, border-color 200ms ease; }
.otq-switch::after { content: ''; position: absolute; top: 4px; left: 4px; width: 14px; height: 14px; border-radius: 50%; background: var(--md-sys-color-outline); transition: left 300ms var(--m3-spring-spatial-fast), width 200ms ease, height 200ms ease, top 200ms ease, background-color 200ms ease; }
.otq-switch[aria-checked='true'] { background: var(--md-sys-color-primary); border-color: var(--md-sys-color-primary); }
.otq-switch[aria-checked='true']::after { left: 20px; top: 1px; width: 20px; height: 20px; background: var(--md-sys-color-on-primary); }
.otq-save { display: flex; gap: 6px; align-items: center; padding: 8px; margin: 0 4px 6px; border-radius: 16px; background: var(--md-sys-color-surface-container-high); flex-shrink: 0; animation: otqIn 300ms var(--m3-spring-spatial-default) both; }
.otq-save input { flex: 1; min-width: 0; height: 36px; border-radius: 10px; border: 1px solid var(--md-sys-color-outline-variant); background: var(--md-sys-color-surface-container); color: inherit; padding: 0 10px; font: inherit; font-size: 13px; outline: none; }
.otq-save input:focus { border-color: var(--md-sys-color-primary); }
.otq-btn { height: 36px; padding: 0 14px; border-radius: 18px; border: 0; cursor: pointer; font: inherit; font-size: 13px; font-weight: 700; background: var(--md-sys-color-primary); color: var(--md-sys-color-on-primary); }
.otq-btn[data-tone='text'] { background: transparent; color: var(--md-sys-color-primary); }
.otq-snack { position: absolute; left: 8px; right: 8px; bottom: 12px; z-index: 10; display: flex; align-items: center; gap: 8px; padding: 6px 6px 6px 14px; border-radius: 14px; background: var(--md-sys-color-inverse-surface); color: var(--md-sys-color-inverse-on-surface); font-size: 13px; font-weight: 600; box-shadow: 0 8px 24px rgba(0,0,0,0.3); animation: otqIn 300ms var(--m3-spring-spatial-default) both; }
.otq-snack span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.otq-snack .otq-btn { background: transparent; color: var(--md-sys-color-inverse-primary); height: 32px; }
@keyframes otqIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
.otq-empty { padding: 18px 8px; text-align: center; font-size: 13px; color: var(--md-sys-color-on-surface-variant); }
`;

interface Item {
  entry: QueueEntry;
  index: number;
}

const Equalizer: React.FC<{ on: boolean }> = ({ on }) => (
  <div className="otq-eq" data-on={on} aria-hidden>
    <span />
    <span />
    <span />
  </div>
);

interface RowProps {
  item: Item;
  current?: boolean;
  past?: boolean;
  playing?: boolean;
  durationText: string;
  reorderable?: boolean;
  onPlay: () => void;
  onPlayNext?: () => void;
  onRemove?: () => void;
  onKeyMove?: (delta: -1 | 1) => void;
  onHandleDown?: (e: React.PointerEvent) => void;
  dragging?: boolean;
  offset?: number;
  rowRef?: (el: HTMLDivElement | null) => void;
}

const Row: React.FC<RowProps> = ({
  item,
  current,
  past,
  playing,
  durationText,
  reorderable,
  onPlay,
  onPlayNext,
  onRemove,
  onKeyMove,
  onHandleDown,
  dragging,
  offset = 0,
  rowRef
}) => {
  const { track } = item.entry;
  return (
    <div
      ref={rowRef}
      className="otq-row"
      role="button"
      tabIndex={0}
      aria-current={current ? 'true' : undefined}
      aria-label={`${track.title} by ${track.artist}${reorderable ? '. Alt+Up or Alt+Down to move' : ''}`}
      data-current={current}
      data-past={past}
      data-dragging={dragging}
      style={offset ? { transform: `translate3d(0, ${offset}px, 0)` } : undefined}
      onClick={onPlay}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPlay();
        } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && onKeyMove) {
          e.preventDefault();
          onKeyMove(e.key === 'ArrowUp' ? -1 : 1);
        } else if ((e.key === 'Delete' || e.key === 'Backspace') && onRemove) {
          e.preventDefault();
          onRemove();
        }
      }}
    >
      {reorderable ? (
        <span
          className="otq-handle"
          onPointerDown={onHandleDown}
          onClick={(e) => e.stopPropagation()}
          title="Drag to reorder"
          aria-hidden
        >
          <span className="material-symbols-rounded" aria-hidden="true">drag_indicator</span>
        </span>
      ) : (
        <span style={{ width: current ? 0 : 22, flex: `0 0 ${current ? 0 : 22}px` }} />
      )}
      <div className="otq-art">
        <img
          src={sizedArtwork(track.thumbnailUrl, 88)}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={handleArtworkError}
        />
        {current && <Equalizer on={Boolean(playing)} />}
      </div>
      <div className="otq-text">
        <span className="otq-title">{track.title}</span>
        <span className="otq-sub">
          {item.entry.tier === 'user' && !current && <span className="otq-badge">Added by you</span>}
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{track.artist}</span>
        </span>
      </div>
      {(onPlayNext || onRemove) && (
        <div className="otq-actions" onClick={(e) => e.stopPropagation()}>
          {onPlayNext && (
            <button type="button" className="otq-icon" onClick={onPlayNext} title="Play next" aria-label="Play next">
              <span className="material-symbols-rounded" aria-hidden="true">queue_play_next</span>
            </button>
          )}
          {onRemove && (
            <button type="button" className="otq-icon" onClick={onRemove} title="Remove from queue" aria-label="Remove from queue">
              <span className="material-symbols-rounded" aria-hidden="true">close</span>
            </button>
          )}
        </div>
      )}
      <span className="otq-time">{durationText}</span>
    </div>
  );
};

/** A list whose rows can be dragged by their handle into a new order. */
const ReorderList: React.FC<{
  items: Item[];
  onMove: (fromIndex: number, toIndex: number) => void;
  renderRow: (
    item: Item,
    pos: number,
    drag: { dragging: boolean; offset: number; onHandleDown: (e: React.PointerEvent) => void; rowRef: (el: HTMLDivElement | null) => void }
  ) => React.ReactNode;
}> = ({ items, onMove, renderRow }) => {
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  type Drag = { from: number; over: number; dy: number; startY: number; pitch: number };
  const [drag, setDragState] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const setDrag = (d: Drag | null) => {
    dragRef.current = d;
    setDragState(d);
  };

  const onHandleDown = (pos: number) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const el = rows.current[pos];
    const next = rows.current[pos + 1] ?? rows.current[pos - 1];
    const pitch = el && next ? Math.abs(next.offsetTop - el.offsetTop) : (el?.offsetHeight ?? 56) + 2;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    setDrag({ from: pos, over: pos, dy: 0, startY: e.clientY, pitch });

    const move = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dy = ev.clientY - d.startY;
      const over = Math.max(0, Math.min(items.length - 1, d.from + Math.round(dy / d.pitch)));
      setDrag({ ...d, dy, over });
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
      const d = dragRef.current;
      setDrag(null);
      if (d && d.over !== d.from) onMove(items[d.from].index, items[d.over].index);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  };

  return (
    <div className="otq-list" role="list">
      {items.map((item, pos) => {
        let offset = 0;
        if (drag) {
          if (pos === drag.from) offset = drag.dy;
          else if (drag.from < drag.over && pos > drag.from && pos <= drag.over) offset = -drag.pitch;
          else if (drag.from > drag.over && pos < drag.from && pos >= drag.over) offset = drag.pitch;
        }
        return (
          <React.Fragment key={item.entry.entryId}>
            {renderRow(item, pos, {
              dragging: drag?.from === pos,
              offset,
              onHandleDown: onHandleDown(pos),
              rowRef: (el) => {
                rows.current[pos] = el;
              }
            })}
          </React.Fragment>
        );
      })}
    </div>
  );
};

export const QueueSheet: React.FC<QueueSheetProps> = ({ isEmbedded = false }) => {
  ensureStyles('otq-queue', CSS);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const queue = usePlayerStore((s) => s.queue);
  const queueIndex = usePlayerStore((s) => s.queueIndex);
  const autoplay = usePlayerStore((s) => s.autoplay);
  const duration = usePlayerStore((s) => s.duration);
  const currentTime = usePlayerStore((s) => s.currentTime);
  const queueUndo = usePlayerStore((s) => s.queueUndo);
  const {
    toggleAutoplay,
    loadRadioQueue,
    jumpToQueueIndex,
    removeFromQueue,
    moveQueueEntry,
    playQueueEntryNext,
    shuffleUpcoming,
    clearUpcomingQueue,
    undoQueueChange,
    setQueueOpen
  } = usePlayerStore.getState();
  const createLocalPlaylist = useTasteStore((s) => s.createLocalPlaylist);

  const [activeMood, setActiveMood] = useState('All');
  const [showHistory, setShowHistory] = useState(false);
  const [saving, setSaving] = useState(false);
  const [playlistName, setPlaylistName] = useState('');
  const [clearArmed, setClearArmed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const currentRef = useRef<HTMLDivElement | null>(null);

  const { history, upcoming, autoplayItems } = useMemo(() => {
    const history: Item[] = [];
    const upcoming: Item[] = [];
    const autoplayItems: Item[] = [];
    queue.forEach((entry, index) => {
      if (index < queueIndex) history.push({ entry, index });
      else if (index > queueIndex) (entry.tier === 'autoplay' ? autoplayItems : upcoming).push({ entry, index });
    });
    return { history, upcoming, autoplayItems };
  }, [queue, queueIndex]);

  const currentEntry: QueueEntry | null =
    queue[queueIndex] || (currentTrack ? { entryId: 'current', track: currentTrack, tier: 'context' } : null);

  // Time left: the rest of this song plus every known upcoming length.
  const summary = useMemo(() => {
    const ahead = [...upcoming, ...autoplayItems];
    let secs = Math.max(0, (duration || 0) - (currentTime || 0));
    let unknown = 0;
    for (const { entry } of ahead) {
      const d = knownDuration(entry.track);
      if (d) secs += d;
      else unknown += 1;
    }
    const songs = `${ahead.length} ${ahead.length === 1 ? 'song' : 'songs'} up next`;
    if (!ahead.length) return 'Nothing up next';
    return `${songs} · ${unknown ? 'at least ' : ''}${formatSpan(secs)} left`;
    // currentTime only matters to the minute
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [upcoming, autoplayItems, duration, Math.floor((currentTime || 0) / 30)]);

  const sourceTitle = upcoming.find((i) => i.entry.tier === 'context')?.entry.sourceTitle || currentEntry?.sourceTitle;

  useEffect(() => {
    if (!clearArmed) return;
    const t = window.setTimeout(() => setClearArmed(false), 3000);
    return () => window.clearTimeout(t);
  }, [clearArmed]);

  useEffect(() => {
    if (!queueUndo && !notice) return;
    const t = window.setTimeout(() => {
      setNotice(null);
      if (queueUndo) usePlayerStore.setState({ queueUndo: null });
    }, 7000);
    return () => window.clearTimeout(t);
  }, [queueUndo, notice]);

  // Keep the current song in view when the panel opens.
  useEffect(() => {
    currentRef.current?.scrollIntoView({ block: 'nearest' });
  }, []);

  const durationText = (entry: QueueEntry, isCurrent = false) => {
    const d = isCurrent && duration > 0 ? duration : knownDuration(entry.track);
    return d ? formatClock(d) : '';
  };

  const moveBy = (list: Item[], pos: number, delta: -1 | 1) => {
    const to = pos + delta;
    if (to < 0 || to >= list.length) return;
    moveQueueEntry(list[pos].index, list[to].index);
  };

  const savePlaylist = () => {
    const tracks = [currentEntry, ...upcoming.map((i) => i.entry), ...autoplayItems.map((i) => i.entry)]
      .filter((e): e is QueueEntry => Boolean(e))
      .map((e) => e.track);
    const name = playlistName.trim() || defaultPlaylistName();
    createLocalPlaylist(name, `Saved from the queue · ${tracks.length} songs`, tracks);
    setSaving(false);
    setPlaylistName('');
    setNotice(`Saved “${name}” to your Library`);
  };

  const ahead = upcoming.length + autoplayItems.length;

  return (
    <div className="otq" style={{ maxWidth: isEmbedded ? '100%' : '760px', margin: '0 auto', padding: isEmbedded ? '0 8px' : '20px 20px 0' }}>
      {!isEmbedded && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span className="material-symbols-rounded" aria-hidden="true" style={{ color: 'var(--md-sys-color-primary)', fontSize: '22px' }}>
              queue_music
            </span>
            <h2 style={{ fontSize: '20px', fontWeight: 800, margin: 0 }}>Up next</h2>
          </div>
          <button type="button" className="otq-icon" onClick={() => setQueueOpen(false)} aria-label="Close queue">
            <span className="material-symbols-rounded" aria-hidden="true">close</span>
          </button>
        </div>
      )}

      <div className="otq-summary">
        <span className="otq-summary-text">{summary}</span>
        <button type="button" className="otq-icon" onClick={shuffleUpcoming} disabled={ahead < 2} title="Shuffle what's up next" aria-label="Shuffle what's up next">
          <span className="material-symbols-rounded" aria-hidden="true">shuffle</span>
        </button>
        <button
          type="button"
          className="otq-icon"
          onClick={() => setSaving((v) => !v)}
          disabled={!currentEntry}
          title="Save queue as a playlist"
          aria-label="Save queue as a playlist"
          aria-expanded={saving}
        >
          <span className="material-symbols-rounded" aria-hidden="true">playlist_add</span>
        </button>
        <button
          type="button"
          className="otq-icon"
          data-armed={clearArmed}
          disabled={!upcoming.length}
          onClick={() => {
            if (clearArmed) {
              clearUpcomingQueue();
              setClearArmed(false);
            } else {
              setClearArmed(true);
            }
          }}
          title={clearArmed ? 'Click again to clear' : 'Clear up next'}
          aria-label={clearArmed ? 'Click again to clear up next' : 'Clear up next'}
        >
          <span className="material-symbols-rounded" aria-hidden="true">{clearArmed ? 'delete_forever' : 'clear_all'}</span>
        </button>
      </div>

      {saving && (
        <form
          className="otq-save"
          onSubmit={(e) => {
            e.preventDefault();
            savePlaylist();
          }}
        >
          <input
            autoFocus
            value={playlistName}
            placeholder={defaultPlaylistName()}
            onChange={(e) => setPlaylistName(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setSaving(false)}
            aria-label="Playlist name"
            maxLength={80}
          />
          <button type="button" className="otq-btn" data-tone="text" onClick={() => setSaving(false)}>
            Cancel
          </button>
          <button type="submit" className="otq-btn">
            Save
          </button>
        </form>
      )}

      <div className="otq-scroll" style={{ padding: isEmbedded ? '4px 2px 120px' : '4px 2px 100px' }}>
        {history.length > 0 && (
          <section>
            <button
              type="button"
              className="otq-label"
              onClick={() => setShowHistory((v) => !v)}
              aria-expanded={showHistory}
              style={{ background: 'none', border: 0, cursor: 'pointer', color: 'var(--md-sys-color-on-surface-variant)' }}
            >
              <span className="material-symbols-rounded" aria-hidden="true" style={{ fontSize: '16px', transform: showHistory ? 'rotate(90deg)' : 'none', transition: 'transform 260ms var(--m3-spring-spatial-fast)' }}>
                chevron_right
              </span>
              History ({history.length})
            </button>
            {showHistory && (
              <div className="otq-list">
                {history.map((item) => (
                  <Row
                    key={item.entry.entryId}
                    item={item}
                    past
                    durationText={durationText(item.entry)}
                    onPlay={() => jumpToQueueIndex(item.index)}
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {currentEntry && (
          <section>
            <div className="otq-label">Now playing</div>
            <Row
              item={{ entry: currentEntry, index: queueIndex }}
              current
              playing={isPlaying}
              durationText={durationText(currentEntry, true)}
              onPlay={() => {}}
              rowRef={(el) => {
                currentRef.current = el;
              }}
            />
          </section>
        )}

        <section>
          <div className="otq-label">
            Up next
            {sourceTitle && <small>from {sourceTitle}</small>}
          </div>
          {upcoming.length ? (
            <ReorderList
              items={upcoming}
              onMove={moveQueueEntry}
              renderRow={(item, pos, drag) => (
                <Row
                  item={item}
                  reorderable
                  durationText={durationText(item.entry)}
                  onPlay={() => jumpToQueueIndex(item.index)}
                  onPlayNext={pos > 0 ? () => playQueueEntryNext(item.index) : undefined}
                  onRemove={() => removeFromQueue(item.index)}
                  onKeyMove={(delta) => moveBy(upcoming, pos, delta)}
                  {...drag}
                />
              )}
            />
          ) : (
            <div className="otq-empty">Nothing queued. Add songs with “Play next” or “Add to queue”.</div>
          )}
        </section>

        <section>
          <div className="otq-label" style={{ justifyContent: 'space-between', paddingRight: '4px' }}>
            <span>Autoplay</span>
            <button
              type="button"
              className="otq-switch"
              role="switch"
              aria-checked={autoplay}
              aria-label="Autoplay similar songs"
              onClick={toggleAutoplay}
            />
          </div>
          {autoplay && (
            <>
              <div className="otq-chips" role="group" aria-label="Autoplay mix">
                {MOOD_CHIPS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    className="otq-chip"
                    data-on={activeMood === chip}
                    aria-pressed={activeMood === chip}
                    onClick={() => {
                      setActiveMood(chip);
                      if (currentTrack) loadRadioQueue(currentTrack.id, chip);
                    }}
                  >
                    {chip}
                  </button>
                ))}
              </div>
              <div className="otq-list">
                {autoplayItems.map((item) => (
                  <Row
                    key={item.entry.entryId}
                    item={item}
                    durationText={durationText(item.entry)}
                    onPlay={() => jumpToQueueIndex(item.index)}
                    onPlayNext={() => playQueueEntryNext(item.index)}
                    onRemove={() => removeFromQueue(item.index)}
                  />
                ))}
              </div>
            </>
          )}
        </section>
      </div>

      {(queueUndo || notice) && (
        <div className="otq-snack" role="status">
          <span>{queueUndo ? queueUndo.label : notice}</span>
          {queueUndo && (
            <button type="button" className="otq-btn" onClick={undoQueueChange}>
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
};

function defaultPlaylistName(): string {
  return `Queue · ${new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
}
