import React from 'react';
import ReactDOM from 'react-dom/client';
import { Analytics } from '@vercel/analytics/react';
import App from './App';
import './theme/fonts.css';
import './theme/tokens.css';
import { invoke } from '@tauri-apps/api/core';
import { isDesktopApp } from './api/desktop';
import { startLocalLibrary } from './library/localLibrary';
import { startRouter } from './navigation/router';
import { useSettingsStore } from './store/settingsStore';
import { startLog } from './diagnostics/log';
import { logPlayback } from './diagnostics/report';
import { startScrobbler } from './scrobble/scrobbler';

startLog();
logPlayback();
startScrobbler();
startRouter();
startLocalLibrary();

// The desktop window starts hidden; show it now that the theme is applied.
if (isDesktopApp()) {
  const { customTitleBar, startInTray } = useSettingsStore.getState();
  invoke('shell_ready', { customTitleBar, startInTray }).catch(() => {});
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
    {/* The website only, and without the part after # (which album or artist is open).
        The desktop app reports nothing. */}
    {!isDesktopApp() && <Analytics beforeSend={(e) => ({ ...e, url: e.url.split('#')[0] })} />}
  </React.StrictMode>
);
