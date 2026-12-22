/** Report a problem: describe it, see exactly what the report holds, then save or post it. */
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { saveFile } from '../../backup/backup';
import { buildReport, issueUrl, openInBrowser } from '../../diagnostics/report';
import { useModalFocus } from '../../hooks/useModalFocus';
import { ensureStyles } from '../player/base/ensureStyles';
import { DIALOG_CSS } from './dialogStyles';

export const ReportProblemModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  ensureStyles('ot-dialog', DIALOG_CSS);
  const ref = useModalFocus<HTMLDivElement>();
  const [what, setWhat] = useState('');
  const [report, setReport] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  // What is shown is what is saved, so it follows the description.
  useEffect(() => {
    let live = true;
    const id = window.setTimeout(() => void buildReport(what).then((r) => live && setReport(r)), report ? 300 : 0);
    return () => {
      live = false;
      window.clearTimeout(id);
    };
  }, [what]);

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };
  const save = async () => {
    saveFile('ourtube-problem-report.txt', await buildReport(what), 'text/plain');
    setMessage('Saved to your downloads.');
  };
  const post = async () => {
    const copied = await copy(await buildReport(what));
    openInBrowser(await issueUrl(what));
    setMessage(
      copied
        ? 'GitHub opened in your browser and the report is copied. Paste it at the end with Ctrl+V.'
        : 'GitHub opened in your browser. Save the report here and attach the file there.'
    );
  };

  return createPortal(
    <div className="otd-scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        className="otd"
        role="dialog"
        aria-modal="true"
        aria-labelledby="otd-report"
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') onClose();
        }}
      >
        <h2 id="otd-report">Report a problem</h2>
        <label>
          What happened, and what were you doing?
          <textarea
            autoFocus
            value={what}
            onChange={(e) => setWhat(e.target.value)}
            placeholder="For example: FLAC songs crackle in bit-perfect mode when I open lyrics"
          />
        </label>
        <label>
          What the report contains
          <pre tabIndex={0} aria-label="Report">{report || 'Collecting…'}</pre>
        </label>
        <p>
          Nothing is sent by itself. Sign-in data, e-mail addresses and your name are taken out, but song titles can still appear, and GitHub
          issues are public. Read it before you share it.
        </p>
        {message && <p role="status">{message}</p>}
        <div className="otd-foot">
          <button type="button" className="otd-b" onClick={onClose}>
            Close
          </button>
          <button type="button" className="otd-b" data-k="tonal" onClick={save} disabled={!report}>
            Save report
          </button>
          <button type="button" className="otd-b" data-k="main" onClick={post} disabled={!report || !what.trim()}>
            Post on GitHub
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
