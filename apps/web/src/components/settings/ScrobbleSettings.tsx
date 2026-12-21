/**
 * Settings → Scrobbling: connect Last.fm and ListenBrainz, switch each on or
 * off, and see what's waiting to be sent.
 */
import React, { useState } from 'react';
import {
  beginLastfmAuth,
  cancelLastfmAuth,
  connectListenBrainz,
  disconnect,
  flushOutbox,
  openLink,
  reopenLastfmAuth,
  setScrobbling,
  useScrobbleStore
} from '../../scrobble/scrobbler';
import { SettingsCard, SettingsDivider, SettingsSectionHeader, SettingsToggleRow } from './SettingsComponents';

const field: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '12px 14px',
  borderRadius: '12px',
  border: '1px solid var(--md-sys-color-outline-variant)',
  background: 'var(--md-sys-color-surface-container-highest)',
  color: 'var(--md-sys-color-on-surface)',
  font: '500 14px/1.2 var(--font-body, inherit)',
  outline: 'none'
};

const button = (variant: 'filled' | 'tonal' | 'text'): React.CSSProperties => ({
  border: 0,
  borderRadius: '999px',
  padding: '10px 18px',
  font: '700 14px/1 var(--font-body, inherit)',
  cursor: 'pointer',
  background:
    variant === 'filled'
      ? 'var(--md-sys-color-primary)'
      : variant === 'tonal'
        ? 'var(--md-sys-color-secondary-container)'
        : 'transparent',
  color:
    variant === 'filled'
      ? 'var(--md-sys-color-on-primary)'
      : variant === 'tonal'
        ? 'var(--md-sys-color-on-secondary-container)'
        : 'var(--md-sys-color-primary)'
});

const Block: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: '12px' }}>{children}</div>
);

const Note: React.FC<{ children: React.ReactNode; tone?: 'error' }> = ({ children, tone }) => (
  <p style={{ margin: 0, fontSize: '13px', lineHeight: 1.5, color: tone === 'error' ? 'var(--md-sys-color-error)' : 'var(--md-sys-color-outline)' }}>
    {children}
  </p>
);

const Link: React.FC<{ href: string; children: React.ReactNode }> = ({ href, children }) => (
  <a
    href={href}
    onClick={(e) => {
      e.preventDefault();
      openLink(href);
    }}
    style={{ color: 'var(--md-sys-color-primary)', fontWeight: 700 }}
  >
    {children}
  </a>
);

function relative(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

export function scrobbleSubtitle(): string {
  const s = useScrobbleStore.getState();
  const names = [s.lastfm?.sessionKey && 'Last.fm', s.listenbrainz && 'ListenBrainz'].filter(Boolean);
  return names.length ? names.join(' · ') : 'Not connected';
}

export const ScrobbleSettings: React.FC = () => {
  const s = useScrobbleStore();
  const [lbToken, setLbToken] = useState('');
  const [apiKey, setApiKey] = useState(s.lastfm?.apiKey ?? '');
  const [apiSecret, setApiSecret] = useState(s.lastfm?.apiSecret ?? '');
  const [busy, setBusy] = useState<'lastfm' | 'listenbrainz' | null>(null);
  const [formError, setFormError] = useState<{ service: 'lastfm' | 'listenbrainz'; message: string } | null>(null);

  const run = async (service: 'lastfm' | 'listenbrainz', task: () => Promise<unknown>) => {
    setBusy(service);
    setFormError(null);
    try {
      await task();
    } catch (err) {
      setFormError({ service, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const errorFor = (service: 'lastfm' | 'listenbrainz') =>
    formError?.service === service ? formError.message : s.lastError?.service === service ? s.lastError.message : null;

  const lastfmConnected = Boolean(s.lastfm?.sessionKey);

  return (
    <div>
      <SettingsSectionHeader
        title="Scrobbling"
        subtitle="Log the songs you listen to. A song counts after half its length or 4 minutes, whichever comes first. Videos aren’t logged."
      />
      <SettingsCard>
        <Block>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
              <span style={{ fontSize: '15px', fontWeight: 700 }}>
                {s.pending === 0 ? 'Everything is sent' : `${s.pending} ${s.pending === 1 ? 'song' : 'songs'} waiting to send`}
              </span>
              <Note>
                {s.lastSentAt ? `Last sent ${relative(s.lastSentAt)}` : 'Songs are kept on this device until they’re sent, so nothing is lost offline.'}
              </Note>
            </div>
            {s.pending > 0 && (
              <button type="button" style={button('tonal')} onClick={() => void flushOutbox()}>
                Send now
              </button>
            )}
          </div>
        </Block>
      </SettingsCard>

      <SettingsSectionHeader title="Last.fm" />
      <SettingsCard>
        {lastfmConnected ? (
          <>
            <SettingsToggleRow
              icon="history"
              title={`Scrobble to ${s.lastfm?.username || 'Last.fm'}`}
              subtitle="Sends “now playing” and each song you finish"
              checked={s.lastfmOn}
              onChange={(on) => setScrobbling('lastfm', on)}
            />
            <SettingsDivider />
            <Block>
              {errorFor('lastfm') && <Note tone="error">{errorFor('lastfm')}</Note>}
              <div>
                <button type="button" style={button('text')} onClick={() => disconnect('lastfm')}>
                  Disconnect Last.fm
                </button>
              </div>
            </Block>
          </>
        ) : s.lastfmAuth ? (
          <Block>
            <span style={{ fontSize: '15px', fontWeight: 700 }}>Waiting for Last.fm…</span>
            <Note>Allow OurTube on the Last.fm page that opened in your browser. This connects on its own once you do.</Note>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button type="button" style={button('tonal')} onClick={reopenLastfmAuth}>
                Open the page again
              </button>
              <button type="button" style={button('text')} onClick={cancelLastfmAuth}>
                Cancel
              </button>
            </div>
          </Block>
        ) : (
          <Block>
            <Note>
              Last.fm needs your own API account (free, takes a minute):{' '}
              <Link href="https://www.last.fm/api/account/create">create one</Link>, then paste its API key and shared secret
              here. They stay on this device.
            </Note>
            <input style={field} placeholder="API key" value={apiKey} onChange={(e) => setApiKey(e.target.value)} spellCheck={false} autoComplete="off" />
            <input
              style={field}
              placeholder="Shared secret"
              type="password"
              value={apiSecret}
              onChange={(e) => setApiSecret(e.target.value)}
              spellCheck={false}
              autoComplete="off"
            />
            {errorFor('lastfm') && <Note tone="error">{errorFor('lastfm')}</Note>}
            <div>
              <button
                type="button"
                style={button('filled')}
                disabled={busy === 'lastfm'}
                onClick={() => run('lastfm', () => beginLastfmAuth(apiKey, apiSecret))}
              >
                {busy === 'lastfm' ? 'Connecting…' : 'Connect Last.fm'}
              </button>
            </div>
          </Block>
        )}
      </SettingsCard>

      <SettingsSectionHeader title="ListenBrainz" />
      <SettingsCard>
        {s.listenbrainz ? (
          <>
            <SettingsToggleRow
              icon="history"
              title={`Submit listens as ${s.listenbrainz.username}`}
              subtitle="Sends “playing now” and each song you finish"
              checked={s.listenbrainzOn}
              onChange={(on) => setScrobbling('listenbrainz', on)}
            />
            <SettingsDivider />
            <Block>
              {errorFor('listenbrainz') && <Note tone="error">{errorFor('listenbrainz')}</Note>}
              <div>
                <button type="button" style={button('text')} onClick={() => disconnect('listenbrainz')}>
                  Disconnect ListenBrainz
                </button>
              </div>
            </Block>
          </>
        ) : (
          <Block>
            <Note>
              Paste your user token from <Link href="https://listenbrainz.org/settings/">your ListenBrainz settings</Link>.
            </Note>
            <input
              style={field}
              placeholder="User token"
              type="password"
              value={lbToken}
              onChange={(e) => setLbToken(e.target.value)}
              spellCheck={false}
              autoComplete="off"
            />
            {errorFor('listenbrainz') && <Note tone="error">{errorFor('listenbrainz')}</Note>}
            <div>
              <button
                type="button"
                style={button('filled')}
                disabled={busy === 'listenbrainz'}
                onClick={() =>
                  run('listenbrainz', async () => {
                    await connectListenBrainz(lbToken);
                    setLbToken('');
                  })
                }
              >
                {busy === 'listenbrainz' ? 'Checking…' : 'Connect ListenBrainz'}
              </button>
            </div>
          </Block>
        )}
      </SettingsCard>
    </div>
  );
};
