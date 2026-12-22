/** Shown instead of a blank window when the app's interface breaks. */
import React from 'react';
import { saveFile } from '../../backup/backup';
import { note } from '../../diagnostics/log';
import { buildReport } from '../../diagnostics/report';
import { ensureStyles } from '../player/base/ensureStyles';

const CSS = `
.otcrash { position: fixed; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; padding: 32px; text-align: center; background: var(--md-sys-color-background); color: var(--md-sys-color-on-surface); font-family: var(--font-body, sans-serif); }
.otcrash h1 { margin: 0; font-size: 26px; font-weight: 800; }
.otcrash p { margin: 0 0 8px; max-width: 460px; font-size: 15px; line-height: 1.55; color: var(--md-sys-color-on-surface-variant); }
.otcrash div { display: flex; gap: 10px; flex-wrap: wrap; justify-content: center; }
.otcrash button { height: 44px; padding: 0 22px; border: 0; border-radius: 22px; font: 700 14px/1 var(--font-body, inherit); cursor: pointer; background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); }
.otcrash button:first-child { background: var(--md-sys-color-primary); color: var(--md-sys-color-on-primary); }
`;

export class CrashScreen extends React.Component<{ children: React.ReactNode }, { broken: boolean; saved: boolean }> {
  state = { broken: false, saved: false };

  static getDerivedStateFromError() {
    return { broken: true };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    note('error', 'The interface broke:', error, (info.componentStack ?? '').split('\n').slice(0, 6).join(' '));
  }

  private save = async () => {
    saveFile('ourtube-problem-report.txt', await buildReport('The app showed its "Something went wrong" screen.'), 'text/plain');
    this.setState({ saved: true });
  };

  render() {
    if (!this.state.broken) return this.props.children;
    ensureStyles('ot-crash', CSS);
    return (
      <div className="otcrash" role="alert">
        <h1>Something went wrong</h1>
        <p>
          {this.state.saved
            ? 'The report is in your downloads. Add it to an issue on the OurTube GitHub page.'
            : 'OurTube ran into a problem and has to reload. Your music, playlists and settings are safe.'}
        </p>
        <div>
          <button type="button" onClick={() => window.location.reload()}>
            Reload
          </button>
          <button type="button" onClick={this.save}>
            Save a problem report
          </button>
        </div>
      </div>
    );
  }
}
