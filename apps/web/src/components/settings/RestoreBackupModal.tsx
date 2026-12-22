/** Shows what a backup holds, where it will go, and restores it. */
import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { accountsHere, count, restoreBackup, suggestTargets, summary, type Backup } from '../../backup/backup';
import { useModalFocus } from '../../hooks/useModalFocus';
import { usePlayerStore } from '../../store/playerStore';
import { ensureStyles } from '../player/base/ensureStyles';
import { DIALOG_CSS } from './dialogStyles';

export const RestoreBackupModal: React.FC<{ backup: Backup; onClose: () => void }> = ({ backup, onClose }) => {
  ensureStyles('ot-dialog', DIALOG_CSS);
  const ref = useModalFocus<HTMLDivElement>();
  const here = useMemo(accountsHere, []);
  const [targets, setTargets] = useState(() => suggestTargets(backup, here));
  const settingsCount = Object.keys(backup.settings).length;
  const [withSettings, setWithSettings] = useState(settingsCount > 0);
  const [state, setState] = useState<'ask' | 'busy' | 'done' | 'failed'>('ask');
  const [problems, setProblems] = useState<string[]>([]);
  const made = new Date(backup.createdAt);
  const nothing = !withSettings && targets.every((t) => !t);

  const run = async () => {
    setState('busy');
    // A song that ends meanwhile would write to the lists being restored.
    if (usePlayerStore.getState().isPlaying) usePlayerStore.getState().togglePlay();
    try {
      setProblems(await restoreBackup(backup, targets, withSettings));
      setState('done');
    } catch (err) {
      console.warn('[OurTube] Restore failed:', err);
      setState('failed');
    }
  };
  // Settings are read when the app starts, so finish with a reload.
  const finish = () => window.location.reload();
  const close = state === 'busy' ? undefined : state === 'ask' ? onClose : finish;

  return createPortal(
    <div className="otd-scrim" onClick={(e) => e.target === e.currentTarget && state === 'ask' && onClose()}>
      <div
        ref={ref}
        className="otd"
        role="dialog"
        aria-modal="true"
        aria-labelledby="otd-restore"
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') close?.();
        }}
      >
        <h2 id="otd-restore">{state === 'done' ? 'Backup restored' : 'Restore this backup?'}</h2>
        {state === 'done' || state === 'failed' ? (
          <>
            {state === 'failed' ? (
              <p role="alert">Something went wrong and not everything was restored. Nothing you had was deleted, so you can try again.</p>
            ) : problems.length > 0 ? (
              <p role="alert">Everything was restored except: {problems.join(', ')}. There may not be enough space.</p>
            ) : (
              <p>Everything you chose is back. OurTube will reload to use it.</p>
            )}
            <div className="otd-foot">
              <button type="button" className="otd-b" data-k="main" onClick={finish}>
                Reload OurTube
              </button>
            </div>
          </>
        ) : (
          <>
            <p>
              {Number.isNaN(made.getTime()) ? 'Made on an unknown date' : `Made on ${made.toLocaleDateString(undefined, { dateStyle: 'long' })}`}
              {backup.appVersion ? ` with OurTube ${backup.appVersion}` : ''}. It is added to what you have now; nothing is deleted.
            </p>
            {backup.accounts.map((a, i) => (
              <div className="otd-acc" key={`${a.id}-${i}`}>
                <div>
                  <strong>{a.name ?? 'Unnamed account'}</strong>
                  <small>{summary(a)}</small>
                </div>
                <select
                  aria-label={`Restore ${a.name ?? 'unnamed account'} to`}
                  value={targets[i]}
                  disabled={state === 'busy'}
                  onChange={(e) => setTargets(targets.map((t, j) => (j === i ? e.target.value : t)))}
                >
                  {here.map((h) => (
                    <option key={h.id} value={h.id}>
                      Add to {h.name}
                    </option>
                  ))}
                  <option value="">Leave out</option>
                </select>
              </div>
            ))}
            {settingsCount > 0 && (
              <label className="otd-check">
                <input type="checkbox" checked={withSettings} disabled={state === 'busy'} onChange={(e) => setWithSettings(e.target.checked)} />
                Also use its settings and theme ({count(settingsCount, 'setting')}, replaces yours)
              </label>
            )}
            <p>You’ll need to sign in again to Discord, Last.fm and ListenBrainz, and choose your music folders again.</p>
            <div className="otd-foot">
              <button type="button" className="otd-b" onClick={onClose} disabled={state === 'busy'}>
                Cancel
              </button>
              <button type="button" className="otd-b" data-k="main" onClick={run} disabled={state === 'busy' || nothing}>
                {state === 'busy' ? 'Restoring…' : 'Restore'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
  );
};
