/** Import a playlist: paste a list or open a CSV, check the matches, save. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { handleArtworkError, sizedArtwork } from '../../api/artworkService';
import { useModalFocus } from '../../hooks/useModalFocus';
import { matchSongs, readSongList, type ImportRow } from '../../library/playlistImport';
import { formatClock } from '../../playback/durations';
import { useTasteStore } from '../../store/tasteStore';
import { ensureStyles } from '../player/base/ensureStyles';

const CSS = `
.oti-scrim { position: fixed; inset: 0; z-index: 10000; background: rgba(0,0,0,0.5); display: flex; align-items: center; justify-content: center; padding: calc(24px + var(--titlebar-h, 0px)) 24px 24px; animation: m3BackdropFade 200ms ease both; }
.oti { width: min(760px, 100%); max-height: 100%; display: flex; flex-direction: column; gap: 16px; padding: 26px; box-sizing: border-box; border-radius: 28px; background: var(--md-sys-color-surface-container); color: var(--md-sys-color-on-surface); box-shadow: 0 24px 60px rgba(0,0,0,0.4); }
.oti h2 { margin: 0; font-size: 22px; font-weight: 800; }
.oti p { margin: 0; font-size: 14px; line-height: 1.55; color: var(--md-sys-color-on-surface-variant); }
.oti textarea, .oti input[type='text'], .oti select { font: 500 14px/1.5 var(--font-body, inherit); color: var(--md-sys-color-on-surface); background: var(--md-sys-color-surface-container-highest); border: 1px solid var(--md-sys-color-outline-variant); border-radius: 14px; padding: 12px 14px; box-sizing: border-box; width: 100%; }
.oti textarea { min-height: 190px; resize: vertical; }
.oti textarea[data-drop='true'] { border: 2px dashed var(--md-sys-color-primary); }
.oti :is(textarea, input, select):focus { outline: 2px solid var(--md-sys-color-primary); outline-offset: -1px; }
.oti-foot { display: flex; gap: 10px; justify-content: flex-end; align-items: center; flex-wrap: wrap; }
.oti-b { height: 42px; padding: 0 20px; border: 0; border-radius: 21px; font: 700 14px/1 var(--font-body, inherit); cursor: pointer; background: transparent; color: var(--md-sys-color-primary); }
.oti-b[data-k='main'] { background: var(--md-sys-color-primary); color: var(--md-sys-color-on-primary); }
.oti-b[data-k='tonal'] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); }
.oti-b:disabled { opacity: 0.45; cursor: default; }
.oti-list { overflow-y: auto; min-height: 120px; margin: 0 -10px; scrollbar-width: thin; }
.oti-row { display: grid; grid-template-columns: 28px minmax(0, 1fr) minmax(0, 1.15fr); gap: 12px; align-items: center; padding: 7px 10px; border-radius: 12px; content-visibility: auto; contain-intrinsic-size: auto 54px; }
.oti-row[data-state='unsure'] { background: color-mix(in srgb, var(--md-sys-color-tertiary-container) 45%, transparent); }
.oti-t { min-width: 0; display: flex; flex-direction: column; font-size: 13.5px; }
.oti-t * { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.oti-t strong { font-weight: 650; }
.oti-t span { color: var(--md-sys-color-on-surface-variant); font-size: 12.5px; }
.oti-m { display: flex; align-items: center; gap: 10px; min-width: 0; }
.oti-m img { width: 38px; height: 38px; border-radius: 9px; object-fit: cover; flex: none; }
.oti-m select { padding: 7px 10px; font-size: 13px; border-radius: 10px; }
.oti-bar { height: 5px; border-radius: 3px; background: var(--md-sys-color-secondary-container); overflow: hidden; }
.oti-bar > div { height: 100%; background: var(--md-sys-color-primary); transition: width 200ms linear; }
`;

const ICON: Record<ImportRow['state'], [string, string, string]> = {
  waiting: ['schedule', 'var(--md-sys-color-outline)', 'Waiting'],
  searching: ['progress_activity', 'var(--md-sys-color-primary)', 'Searching'],
  matched: ['check_circle', 'var(--md-sys-color-primary)', 'Found'],
  unsure: ['help', 'var(--md-sys-color-tertiary)', 'Check this one'],
  missing: ['cancel', 'var(--md-sys-color-error)', 'Not found'],
  failed: ['wifi_off', 'var(--md-sys-color-error)', 'Search failed']
};

export const ImportPlaylistModal: React.FC<{ onClose: () => void; onDone: () => void }> = ({ onClose, onDone }) => {
  ensureStyles('ot-import', CSS);
  const dialogRef = useModalFocus<HTMLDivElement>();
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const job = useRef<AbortController | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const preview = useMemo(() => readSongList(text), [text]);

  useEffect(() => () => job.current?.abort(), []);

  const readFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 5_000_000) return setProblem('That file is too large to be a song list.');
    const content = await f.text();
    if (!readSongList(content).length) return setProblem('No songs found in that file. It needs a title and an artist column.');
    setProblem(null);
    setText(content);
    setName((n) => n || f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim());
  };

  const work = (list: ImportRow[]) => {
    job.current?.abort();
    const control = new AbortController();
    job.current = control;
    void matchSongs(list, (i, change) => setRows((r) => r && r.map((row, k) => (k === i ? { ...row, ...change } : row))), control.signal);
  };
  const start = () => {
    const list = preview.map((wanted): ImportRow => ({ wanted, state: 'waiting', options: [] }));
    setRows(list);
    work(list);
  };

  const count = (s: ImportRow['state']) => rows?.filter((r) => r.state === s).length ?? 0;
  const done = rows ? rows.length - count('waiting') - count('searching') : 0;
  const finished = rows !== null && done === rows.length;
  const chosen = rows?.flatMap((r) => (r.match ? [r.match] : [])) ?? [];

  const save = () => {
    // The same song listed twice is kept once.
    const unique = [...new Map(chosen.map((t) => [t.id, t])).values()];
    useTasteStore.getState().createLocalPlaylist(name.trim() || 'Imported playlist', undefined, unique);
    onDone();
  };

  return createPortal(
    <div className="oti-scrim" onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onClose(); }}>
      <div ref={dialogRef} className="oti" role="dialog" aria-modal="true" aria-label="Import a playlist">
        <h2>Import a playlist</h2>
        {!rows ? (
          <>
            <p>
              Paste songs, one per line, like <em>Artist - Title</em>, or drop in a CSV file. For Spotify, export the playlist
              with Exportify (exportify.net) and open the file it gives you.
            </p>
            <textarea
              aria-label="Songs"
              value={text}
              data-drop={dropping}
              placeholder={'Neon Avenue - Sodium Lights\nKaia - Paper Moons'}
              onChange={(e) => { setText(e.target.value); setProblem(null); }}
              onDragOver={(e) => { e.preventDefault(); setDropping(true); }}
              onDragLeave={() => setDropping(false)}
              onDrop={(e) => {
                if (!e.dataTransfer.files.length) return setDropping(false);
                e.preventDefault();
                setDropping(false);
                void readFile(e.dataTransfer.files[0]);
              }}
              spellCheck={false}
            />
            <input type="text" aria-label="Playlist name" placeholder="Playlist name" value={name} onChange={(e) => setName(e.target.value)} />
            {problem && <p role="alert" style={{ color: 'var(--md-sys-color-error)' }}>{problem}</p>}
            <div className="oti-foot">
              <input ref={file} type="file" accept=".csv,.txt,.tsv,text/csv,text/plain" hidden onChange={(e) => { void readFile(e.target.files?.[0]); e.target.value = ''; }} />
              <button type="button" className="oti-b" data-k="tonal" style={{ marginRight: 'auto' }} onClick={() => file.current?.click()}>Open a file</button>
              <button type="button" className="oti-b" onClick={onClose}>Cancel</button>
              <button type="button" className="oti-b" data-k="main" disabled={!preview.length} onClick={start}>
                {preview.length ? `Find ${preview.length} ${preview.length === 1 ? 'song' : 'songs'}` : 'Find songs'}
              </button>
            </div>
          </>
        ) : (
          <>
            <div role="status">
              <p style={{ marginBottom: 8 }}>
                {finished
                  ? [`${chosen.length} of ${rows.length} found`, count('unsure') && `${count('unsure')} to check`, count('missing') && `${count('missing')} not found`, count('failed') && `${count('failed')} couldn’t be searched`].filter(Boolean).join(' · ')
                  : `Searching YouTube Music, ${done} of ${rows.length}`}
              </p>
              {!finished && <div className="oti-bar"><div style={{ width: `${(done / rows.length) * 100}%` }} /></div>}
            </div>
            <div className="oti-list">
              {rows.map((r, i) => {
                const [icon, color, label] = ICON[r.state];
                return (
                  <div key={i} className="oti-row" data-state={r.state}>
                    <span className="material-symbols-rounded" role="img" aria-label={label} title={label} style={{ color, fontSize: 22 }}>{icon}</span>
                    <div className="oti-t"><strong>{r.wanted.title}</strong><span>{r.wanted.artist}</span></div>
                    <div className="oti-m">
                      {r.match && <img src={sizedArtwork(r.match.thumbnailUrl, 96)} alt="" referrerPolicy="no-referrer" loading="lazy" onError={handleArtworkError} />}
                      {r.options.length > 0 && (r.state !== 'matched' || !r.match) ? (
                        <select
                          aria-label={`Match for ${r.wanted.title}`}
                          value={r.match?.id ?? ''}
                          onChange={(e) => setRows((all) => all && all.map((row, k) => (k === i ? { ...row, match: row.options.find((o) => o.id === e.target.value) } : row)))}
                        >
                          <option value="">Leave out</option>
                          {r.options.map((o) => (
                            <option key={o.id} value={o.id}>{`${o.title} · ${o.artist}${o.duration ? ` (${formatClock(o.duration)})` : ''}`}</option>
                          ))}
                        </select>
                      ) : r.match ? (
                        <div className="oti-t"><strong>{r.match.title}</strong><span>{r.match.artist}</span></div>
                      ) : (
                        <div className="oti-t"><span>{r.state === 'missing' || r.state === 'failed' ? label : ''}</span></div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <input type="text" aria-label="Playlist name" placeholder="Playlist name" value={name} onChange={(e) => setName(e.target.value)} />
            <div className="oti-foot">
              {finished && count('failed') > 0 && (
                <button type="button" className="oti-b" data-k="tonal" style={{ marginRight: 'auto' }} onClick={() => work(rows)}>Try the failed ones again</button>
              )}
              <button type="button" className="oti-b" onClick={() => { job.current?.abort(); setRows(null); }}>Back</button>
              <button type="button" className="oti-b" data-k="main" disabled={!chosen.length} onClick={save}>
                Save {chosen.length} {chosen.length === 1 ? 'song' : 'songs'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
  );
};
