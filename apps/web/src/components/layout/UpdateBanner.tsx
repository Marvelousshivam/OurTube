import React from 'react';
import { useUpdaterStore } from '../../api/desktopUpdater';

/** Desktop: a small card offering the new version once the updater finds one. */
export const UpdateBanner: React.FC = () => {
  const { status, availableVersion, dismissedVersion, progress, error, installNow, dismiss } =
    useUpdaterStore();

  const busy = status === 'downloading' || status === 'installing';
  const show =
    (status === 'available' && availableVersion && availableVersion !== dismissedVersion) ||
    busy ||
    (status === 'error' && availableVersion);
  if (!show) return null;

  const label =
    status === 'downloading'
      ? progress !== null
        ? `Downloading ${Math.round(progress * 100)}%`
        : 'Downloading…'
      : status === 'installing'
        ? 'Installing… OurTube will restart'
        : status === 'error'
          ? `Update failed: ${error ?? 'unknown error'}`
          : `OurTube ${availableVersion} is ready`;

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: 'fixed',
        right: 20,
        top: 'calc(20px + var(--titlebar-h, 0px))',
        zIndex: 9998,
        width: 320,
        padding: '14px 16px',
        borderRadius: 20,
        background: 'var(--md-sys-color-surface-container-high)',
        color: 'var(--md-sys-color-on-surface)',
        border: '1px solid var(--md-sys-color-outline-variant)',
        boxShadow: '0 8px 28px rgba(0,0,0,0.3)',
        display: 'flex',
        flexDirection: 'column',
        gap: 10
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span
          className="material-symbols-rounded" aria-hidden="true"
          style={{ fontSize: 22, color: 'var(--md-sys-color-primary)' }}
        >
          system_update
        </span>
        <span style={{ fontSize: 14, fontWeight: 700, flex: 1 }}>{label}</span>
      </div>

      {busy && (
        <div
          style={{
            height: 4,
            borderRadius: 2,
            background: 'var(--md-sys-color-outline-variant)',
            overflow: 'hidden'
          }}
        >
          <div
            style={{
              height: '100%',
              width: `${Math.round((progress ?? 0.3) * 100)}%`,
              background: 'var(--md-sys-color-primary)',
              transition: 'width 200ms linear'
            }}
          />
        </div>
      )}

      {!busy && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button
            type="button"
            onClick={dismiss}
            style={{
              height: 36,
              padding: '0 14px',
              borderRadius: 18,
              border: 0,
              background: 'transparent',
              color: 'var(--md-sys-color-primary)',
              fontWeight: 700,
              cursor: 'pointer'
            }}
          >
            Later
          </button>
          <button
            type="button"
            onClick={installNow}
            style={{
              height: 36,
              padding: '0 16px',
              borderRadius: 18,
              border: 0,
              background: 'var(--md-sys-color-primary)',
              color: 'var(--md-sys-color-on-primary)',
              fontWeight: 700,
              cursor: 'pointer'
            }}
          >
            {status === 'error' ? 'Try again' : 'Restart and update'}
          </button>
        </div>
      )}
    </div>
  );
};
