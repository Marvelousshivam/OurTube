/**
 * The lyrics panel (desktop side panel and the mobile sheet).
 *
 * A slim toolbar sits above the lyrics instead of over them: pronunciation
 * and translation (shown under each line), text size, the lyrics source
 * (with a one-tap "wrong lyrics" switch), timing, sharing a lyric card, and
 * a menu for download and source settings. The source and timing picked for
 * a song are remembered for that song (lyrics/memory.ts).
 */
import React, { useEffect, useRef, useState } from 'react';
import { usePlayerStore } from '../../store/playerStore';
import { writeLrc, writeTtml } from '../../lyrics/ttml';
import { line } from '../../lyrics/model';
import { enabledSources, useLyricsSettings } from '../../lyrics/settings';
import { sourceById, type LyricsSourceId } from '../../lyrics/sources';
import { useLyricExtras, useLyricsExtras } from '../../lyrics/extras';
import { TRANSLATION_LANGUAGES } from '../../lyrics/translate';
import { LyricsSettingsModal } from './LyricsSettingsModal';
import { LyricsView } from './LyricsView';
import { LyricCardModal } from './LyricCardModal';
import { ensureStyles } from '../player/base/ensureStyles';

const MAX_CARD_LINES = 4;

const CSS = `
.otls { display: flex; flex-direction: column; height: 100%; width: 100%; min-height: 0; position: relative; color: var(--md-sys-color-on-surface); }
.otls-bar { display: flex; align-items: center; gap: 2px; padding: 8px 2px; flex-shrink: 0; min-width: 0; }
.otls-bar > * { flex-shrink: 0; }
.otls-bar > [data-shrink] { flex-shrink: 1; min-width: 0; }
.otls-sep { width: 1px; height: 22px; background: var(--md-sys-color-outline-variant); margin: 0 4px; }
.otls-btn {
  height: 36px; min-width: 36px; padding: 0 9px; border-radius: 18px; border: 0; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  background: transparent; color: var(--md-sys-color-on-surface-variant); font: inherit; font-size: 12.5px; font-weight: 700;
  transition: background-color 150ms ease, border-radius 260ms var(--m3-spring-spatial-fast), transform 260ms var(--m3-spring-spatial-fast);
}
.otls-btn:hover { background: color-mix(in srgb, var(--md-sys-color-on-surface) 9%, transparent); color: var(--md-sys-color-on-surface); }
.otls-btn:active { transform: scale(0.92); }
.otls-btn:disabled { opacity: 0.35; cursor: default; }
.otls-btn[aria-pressed='true'] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); border-radius: 12px; }
.otls-btn .material-symbols-rounded { font-size: 19px; }
.otls-source { max-width: 120px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@container (max-width: 560px) { .otls-label { display: none; } }
.otls { container-type: inline-size; }
.otls-menu {
  position: absolute; z-index: 30; top: 50px; right: 4px; width: 280px; max-height: 70%; overflow-y: auto;
  padding: 8px; border-radius: 20px; background: var(--md-sys-color-surface-container-highest);
  box-shadow: 0 12px 36px rgba(0,0,0,0.4); animation: otlsIn 260ms var(--m3-spring-spatial-default) both;
}
@keyframes otlsIn { from { opacity: 0; transform: translateY(-6px) scale(0.98); } to { opacity: 1; transform: none; } }
.otls-menu h4 { margin: 6px 10px 4px; font-size: 11px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: var(--md-sys-color-primary); }
.otls-item { width: 100%; display: flex; align-items: center; gap: 10px; padding: 9px 10px; border: 0; border-radius: 12px; background: transparent; color: inherit; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; text-align: left; }
.otls-item:hover { background: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent); }
.otls-item[aria-checked='true'] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); }
.otls-item .material-symbols-rounded { font-size: 18px; }
.otls-item small { margin-left: auto; font-size: 11px; opacity: 0.7; font-weight: 600; }
.otls-timing { display: flex; align-items: center; gap: 4px; padding: 4px 6px; }
.otls-timing span { flex: 1; text-align: center; font-variant-numeric: tabular-nums; font-weight: 800; font-size: 13px; }
.otls-select { display: flex; align-items: center; gap: 8px; padding: 8px 8px 8px 14px; margin: 0 2px 6px; border-radius: 16px; background: var(--md-sys-color-primary-container); color: var(--md-sys-color-on-primary-container); font-size: 13px; font-weight: 700; flex-shrink: 0; animation: otlsIn 260ms var(--m3-spring-spatial-default) both; }
.otls-select span { flex: 1; }
.otls-select button { height: 34px; padding: 0 14px; border-radius: 17px; border: 0; font: inherit; font-weight: 800; cursor: pointer; background: transparent; color: inherit; }
.otls-select button[data-primary='true'] { background: var(--md-sys-color-primary); color: var(--md-sys-color-on-primary); }
.otls-select button:disabled { opacity: 0.5; cursor: default; }
.otls-note { margin: 0 6px 6px; font-size: 12px; color: var(--md-sys-color-on-surface-variant); flex-shrink: 0; }
.otls-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; text-align: center; padding: 24px; color: var(--md-sys-color-on-surface-variant); }
.otls-empty .material-symbols-rounded { font-size: 40px; color: var(--md-sys-color-outline); }
.otls-spin { animation: otlsSpin 1s linear infinite; }
@keyframes otlsSpin { to { transform: rotate(360deg); } }
`;

interface LyricsSheetProps {
  isEmbedded?: boolean;
}

function offsetText(ms: number): string {
  if (!ms) return '0.00 s';
  return `${ms > 0 ? '+' : '−'}${(Math.abs(ms) / 1000).toFixed(2)} s`;
}

export const LyricsSheet: React.FC<LyricsSheetProps> = ({ isEmbedded = false }) => {
  ensureStyles('otls-lyrics', CSS);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const lyricsData = usePlayerStore((s) => s.lyricsData);
  const isLyricsLoading = usePlayerStore((s) => s.isLyricsLoading);
  const sourceStates = usePlayerStore((s) => s.lyricsSourceStates);
  const selectedSource = usePlayerStore((s) => s.selectedLyricsSource);
  const offsetMs = usePlayerStore((s) => s.lyricsTimingOffsetMs);
  const { setLyricsOpen, setSelectedLyricsSource, setLyricsTimingOffsetMs, loadLyricsForTrack } = usePlayerStore.getState();

  // Re-render the source list when the user reorders or disables sources.
  useLyricsSettings((s) => s.order);
  useLyricsSettings((s) => s.disabled);

  const extras = useLyricExtras();
  const translateOn = useLyricsExtras((s) => s.translate);
  const romanizeOn = useLyricsExtras((s) => s.romanize);
  const fontScale = useLyricsExtras((s) => s.fontScale);
  const lang = useLyricsExtras((s) => s.lang);
  const { set: setExtras, setLang } = useLyricsExtras.getState();

  const [menu, setMenu] = useState<null | 'source' | 'more' | 'lang'>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [card, setCard] = useState<string[] | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // Make sure lyrics are loading for the song on screen.
  useEffect(() => {
    if (currentTrack && !lyricsData && !isLyricsLoading) void loadLyricsForTrack(currentTrack);
    setSelecting(false);
    setPicked(new Set());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack?.id]);

  // Close menus on outside click or Escape.
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.otls-menu, [data-menu-trigger]')) setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(null);
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  if (!currentTrack) return null;

  const lines = lyricsData?.lines ?? [];
  const hasLyrics = lines.length > 0;
  const sources = enabledSources();
  const activeSource = (lyricsData?.sourceId as LyricsSourceId | undefined) ?? selectedSource ?? undefined;
  const sourceLabel = selectedSource
    ? sourceById(selectedSource)?.label ?? selectedSource
    : lyricsData?.provider
      ? `Auto · ${lyricsData.provider}`
      : 'Auto';

  // "Wrong lyrics": the next source that hasn't already come back empty.
  const wrongLyrics = () => {
    if (!sources.length) return;
    const start = activeSource ? sources.indexOf(activeSource) : -1;
    for (let k = 1; k <= sources.length; k++) {
      const id = sources[(start + k + sources.length) % sources.length];
      if (id === activeSource || sourceStates[id] === 'missing') continue;
      void setSelectedLyricsSource(id);
      return;
    }
    setMenu('source');
  };

  const download = () => {
    if (!lyricsData || !hasLyrics) return;
    const word = Boolean(lyricsData.wordSynced);
    const content = word
      ? lyricsData.ttml || writeTtml(lines.map((l) => line(Math.round(l.time * 1000), l.text)))
      : writeLrc(lines.map((l) => line(Math.round(l.time * 1000), l.text)));
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${`${currentTrack.artist} - ${currentTrack.title}`.replace(/[\\/:*?"<>|]+/g, '_')}.${word ? 'ttml' : 'lrc'}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setMenu(null);
  };

  const togglePick = (i: number) => {
    if (!lines[i]?.text.trim()) return;
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else if (next.size < MAX_CARD_LINES) next.add(i);
      return next;
    });
  };

  const stateIcon = (id: LyricsSourceId) => {
    const st = sourceStates[id];
    if (st === 'pending') return <span className="material-symbols-rounded otls-spin" aria-hidden="true">progress_activity</span>;
    if (st === 'found') return <span className="material-symbols-rounded" aria-hidden="true">check_circle</span>;
    if (st === 'missing') return <span className="material-symbols-rounded" aria-hidden="true" style={{ opacity: 0.5 }}>block</span>;
    return <span className="material-symbols-rounded" aria-hidden="true" style={{ opacity: 0.4 }}>radio_button_unchecked</span>;
  };

  return (
    <div
      className="otls"
      ref={rootRef}
      style={{ padding: isEmbedded ? '0' : '16px 16px 0', maxWidth: isEmbedded ? '100%' : '760px', margin: '0 auto' }}
    >
      {!isEmbedded && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
          <div style={{ minWidth: 0 }}>
            <h2 style={{ margin: 0, fontSize: '20px', fontWeight: 800 }}>Lyrics</h2>
            <div style={{ fontSize: '12.5px', color: 'var(--md-sys-color-on-surface-variant)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {currentTrack.title} · {currentTrack.artist}
            </div>
          </div>
          <button type="button" className="otls-btn" onClick={() => setLyricsOpen(false)} aria-label="Close lyrics">
            <span className="material-symbols-rounded" aria-hidden="true">close</span>
          </button>
        </div>
      )}

      <div className="otls-bar" role="toolbar" aria-label="Lyrics options">
        {extras.canRomanize && (
          <button
            type="button"
            className="otls-btn"
            aria-pressed={romanizeOn}
            disabled={!hasLyrics}
            onClick={() => setExtras({ romanize: !romanizeOn })}
            title="Show how to pronounce each line"
          >
            <span className="material-symbols-rounded" aria-hidden="true">record_voice_over</span>
            <span className="otls-label">Pronounce</span>
          </button>
        )}
        <button
          type="button"
          className="otls-btn"
          aria-pressed={translateOn}
          disabled={!hasLyrics}
          onClick={() => setExtras({ translate: !translateOn })}
          title="Show a translation under each line"
        >
          <span className="material-symbols-rounded" aria-hidden="true">translate</span>
          <span className="otls-label">Translate</span>
        </button>
        {translateOn && (
          <button
            type="button"
            className="otls-btn"
            data-menu-trigger
            onClick={() => setMenu(menu === 'lang' ? null : 'lang')}
            aria-expanded={menu === 'lang'}
            title="Translate into"
          >
            {TRANSLATION_LANGUAGES.find((l) => l.code === lang)?.name ?? lang}
            <span className="material-symbols-rounded" aria-hidden="true" style={{ fontSize: '16px' }}>expand_more</span>
          </button>
        )}
        <span className="otls-sep" />
        <button
          type="button"
          className="otls-btn"
          onClick={() => setExtras({ fontScale: Math.max(0.8, +(fontScale - 0.1).toFixed(2)) })}
          disabled={fontScale <= 0.8}
          title="Smaller text"
          aria-label="Smaller text"
        >
          <span className="material-symbols-rounded" aria-hidden="true">text_decrease</span>
        </button>
        <button
          type="button"
          className="otls-btn"
          onClick={() => setExtras({ fontScale: Math.min(1.5, +(fontScale + 0.1).toFixed(2)) })}
          disabled={fontScale >= 1.5}
          title="Larger text"
          aria-label="Larger text"
        >
          <span className="material-symbols-rounded" aria-hidden="true">text_increase</span>
        </button>
        <div style={{ flex: '1 1 0', minWidth: 0 }} data-shrink />
        <button
          type="button"
          className="otls-btn"
          aria-pressed={selecting}
          disabled={!hasLyrics}
          onClick={() => {
            setSelecting((v) => !v);
            setPicked(new Set());
          }}
          title="Share lines as an image"
          aria-label="Share lines as an image"
        >
          <span className="material-symbols-rounded" aria-hidden="true">ios_share</span>
        </button>
        <button
          type="button"
          className="otls-btn"
          data-menu-trigger
          onClick={() => setMenu(menu === 'source' ? null : 'source')}
          aria-expanded={menu === 'source'}
          title={`Lyrics source: ${sourceLabel}`}
          data-shrink
        >
          <span className="material-symbols-rounded" aria-hidden="true">{isLyricsLoading ? 'progress_activity' : 'library_music'}</span>
          <span className="otls-source">{selectedSource ? sourceLabel : lyricsData?.provider ?? 'Auto'}</span>
        </button>
        <button
          type="button"
          className="otls-btn"
          data-menu-trigger
          onClick={() => setMenu(menu === 'more' ? null : 'more')}
          aria-expanded={menu === 'more'}
          title="Timing and more"
          aria-label="Timing and more"
        >
          <span className="material-symbols-rounded" aria-hidden="true">more_vert</span>
        </button>
      </div>

      {translateOn && extras.sameLanguage && (
        <div className="otls-note">These lyrics are already in {TRANSLATION_LANGUAGES.find((l) => l.code === lang)?.name ?? lang}.</div>
      )}
      {extras.error && <div className="otls-note">{extras.error}.</div>}

      {selecting && (
        <div className="otls-select" role="status">
          <span>
            {picked.size ? `${picked.size} of ${MAX_CARD_LINES} lines` : `Pick up to ${MAX_CARD_LINES} lines`}
          </span>
          <button
            type="button"
            onClick={() => {
              setSelecting(false);
              setPicked(new Set());
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            data-primary="true"
            disabled={!picked.size}
            onClick={() => setCard([...picked].sort((a, b) => a - b).map((i) => lines[i].text.trim()))}
          >
            Create card
          </button>
        </div>
      )}

      {menu === 'lang' && (
        <div className="otls-menu" role="menu" aria-label="Translate into" style={{ left: 4, right: 'auto' }}>
          <h4>Translate into</h4>
          {TRANSLATION_LANGUAGES.map((l) => (
            <button
              key={l.code}
              type="button"
              role="menuitemradio"
              aria-checked={lang === l.code}
              className="otls-item"
              onClick={() => {
                setLang(l.code);
                setMenu(null);
              }}
            >
              {l.name}
            </button>
          ))}
        </div>
      )}

      {menu === 'source' && (
        <div className="otls-menu" role="menu" aria-label="Lyrics source">
          {hasLyrics && sources.length > 1 && (
            <button
              type="button"
              className="otls-item"
              onClick={() => {
                wrongLyrics();
                setMenu(null);
              }}
            >
              <span className="material-symbols-rounded" aria-hidden="true">swap_horiz</span>
              Wrong lyrics? Try the next source
            </button>
          )}
          <h4>Source for this song</h4>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={!selectedSource}
            className="otls-item"
            onClick={() => {
              void setSelectedLyricsSource(null);
              setMenu(null);
            }}
          >
            <span className="material-symbols-rounded" aria-hidden="true">auto_awesome</span>
            Best available
          </button>
          {sources.map((id) => (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={selectedSource === id}
              className="otls-item"
              onClick={() => {
                void setSelectedLyricsSource(id);
                setMenu(null);
              }}
            >
              {stateIcon(id)}
              {sourceById(id)?.label ?? id}
              {activeSource === id && <small>showing</small>}
            </button>
          ))}
        </div>
      )}

      {menu === 'more' && (
        <div className="otls-menu" role="menu" aria-label="Timing and more">
          <h4>Timing for this song</h4>
          <div className="otls-timing">
            <button type="button" className="otls-btn" onClick={() => setLyricsTimingOffsetMs(offsetMs - 250)} aria-label="Lyrics earlier by a quarter second" title="Earlier">
              <span className="material-symbols-rounded" aria-hidden="true">remove</span>
            </button>
            <span>{offsetText(offsetMs)}</span>
            <button type="button" className="otls-btn" onClick={() => setLyricsTimingOffsetMs(offsetMs + 250)} aria-label="Lyrics later by a quarter second" title="Later">
              <span className="material-symbols-rounded" aria-hidden="true">add</span>
            </button>
            <button type="button" className="otls-btn" onClick={() => setLyricsTimingOffsetMs(0)} disabled={!offsetMs} aria-label="Reset timing" title="Reset">
              <span className="material-symbols-rounded" aria-hidden="true">restart_alt</span>
            </button>
          </div>
          <button type="button" className="otls-item" onClick={download} disabled={!hasLyrics}>
            <span className="material-symbols-rounded" aria-hidden="true">download</span>
            Download lyrics
            <small>{lyricsData?.wordSynced ? '.ttml' : '.lrc'}</small>
          </button>
          <button
            type="button"
            className="otls-item"
            onClick={() => {
              setMenu(null);
              setSettingsOpen(true);
            }}
          >
            <span className="material-symbols-rounded" aria-hidden="true">tune</span>
            Lyrics sources and order
          </button>
        </div>
      )}

      {hasLyrics ? (
        <div style={{ flex: 1, minHeight: 0 }}>
          <LyricsView
            variant="panel"
            fontScale={fontScale}
            translations={translateOn ? extras.translations : null}
            romanizations={romanizeOn ? extras.romanizations : null}
            selecting={selecting}
            selected={picked}
            onToggleSelect={togglePick}
            anchor={0.36}
          />
        </div>
      ) : (
        <div className="otls-empty">
          {isLyricsLoading ? (
            <>
              <span className="material-symbols-rounded otls-spin" aria-hidden="true">progress_activity</span>
              <div>Looking for lyrics…</div>
            </>
          ) : (
            <>
              <span className="material-symbols-rounded" aria-hidden="true">lyrics</span>
              <div style={{ fontWeight: 700, color: 'var(--md-sys-color-on-surface)' }}>No lyrics found</div>
              <div style={{ fontSize: '13px' }}>
                {selectedSource ? `${sourceById(selectedSource)?.label ?? selectedSource} doesn't have this song.` : 'None of your lyrics sources have this song.'}
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                {selectedSource && (
                  <button type="button" className="otls-btn" aria-pressed="true" onClick={() => void setSelectedLyricsSource(null)}>
                    Try all sources
                  </button>
                )}
                <button type="button" className="otls-btn" data-menu-trigger onClick={() => setMenu('source')}>
                  Pick a source
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {card && <LyricCardModal track={currentTrack} lines={card} onClose={() => setCard(null)} />}
      <LyricsSettingsModal isOpen={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
};
