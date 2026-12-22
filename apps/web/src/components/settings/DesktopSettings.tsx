/**
 * Settings → Desktop App: start with Windows, the title bar, and global
 * hotkeys with their editor.
 */
import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { captureKeys, effectiveKeys, HOTKEY_ACTIONS, keyParts, pauseHotkeys, useHotkeyErrors, type HotkeyAction } from '../../api/hotkeys';
import { useSettingsStore } from '../../store/settingsStore';
import { SettingsDivider, SettingsToggleRow } from './SettingsComponents';

export const DesktopStartupRows: React.FC = () => {
  const settings = useSettingsStore();
  // Windows owns this switch (Task Manager can change it too), so ask it.
  const [autostart, setAutostart] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<boolean>('autostart_get').then((on) => setAutostart(Boolean(on))).catch(() => {});
  }, []);

  const change = (on: boolean) => {
    setError(null);
    invoke<boolean>('autostart_set', { enabled: on })
      .then((now) => setAutostart(Boolean(now)))
      .catch((e) => setError(`Windows didn’t accept the change: ${e}`));
  };

  return (
    <>
      <SettingsToggleRow
        icon="rocket_launch"
        title="Start with Windows"
        subtitle={error ?? 'Opens OurTube when you sign in'}
        checked={autostart}
        onChange={change}
      />
      {autostart && (
        <>
          <SettingsDivider />
          <SettingsToggleRow
            icon="visibility_off"
            title="Start in the tray"
            subtitle="No window at sign-in; click the tray icon to open it"
            checked={settings.startInTray}
            onChange={settings.setStartInTray}
          />
        </>
      )}
      <SettingsDivider />
      <SettingsToggleRow
        icon="web_asset"
        title="OurTube title bar"
        subtitle="The theme reaches the top of the window, with back and forward buttons. Off uses the Windows title bar."
        checked={settings.customTitleBar}
        onChange={settings.setCustomTitleBar}
      />
    </>
  );
};

const chip: React.CSSProperties = {
  padding: '3px 8px',
  borderRadius: '7px',
  fontSize: '12px',
  fontWeight: 700,
  background: 'var(--md-sys-color-surface-container-highest)',
  border: '1px solid var(--md-sys-color-outline-variant)',
  color: 'var(--md-sys-color-on-surface)'
};
const iconButton: React.CSSProperties = {
  width: '32px',
  height: '32px',
  border: 0,
  borderRadius: '16px',
  background: 'transparent',
  color: 'var(--md-sys-color-on-surface-variant)',
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center'
};

export const HotkeyRows: React.FC = () => {
  const { hotkeysEnabled, hotkeys, setHotkeysEnabled, setHotkey } = useSettingsStore();
  const errors = useHotkeyErrors((s) => s.errors);
  const [editing, setEditing] = useState<HotkeyAction | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const current = effectiveKeys(hotkeys);
  const currentRef = useRef(current);
  currentRef.current = current;

  useEffect(() => {
    if (!editing) return;
    pauseHotkeys(true);
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.code === 'Escape') return setEditing(null);
      const got = captureKeys(e);
      if ('waiting' in got) return;
      if ('problem' in got) return setProblem(got.problem);
      const clash = HOTKEY_ACTIONS.find((a) => a.action !== editing && currentRef.current[a.action] === got.keys);
      if (clash) return setProblem(`Already used for “${clash.label}”`);
      setHotkey(editing, got.keys);
      setEditing(null);
    };
    const cancel = () => setEditing(null);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', cancel);
      pauseHotkeys(false);
    };
  }, [editing, setHotkey]);

  return (
    <>
      <SettingsToggleRow
        icon="keyboard"
        title="Global hotkeys"
        subtitle="Control the music while you’re in another app or a game"
        checked={hotkeysEnabled}
        onChange={(on) => {
          setEditing(null);
          setHotkeysEnabled(on);
        }}
      />
      {hotkeysEnabled && (
        <div style={{ padding: '4px 20px 16px', display: 'flex', flexDirection: 'column' }}>
          {HOTKEY_ACTIONS.map(({ action, label, keys }) => {
            const isEditing = editing === action;
            const note = isEditing ? problem : current[action] ? errors[action] : null;
            return (
              <div key={action} style={{ display: 'flex', alignItems: 'center', gap: '8px', minHeight: '44px' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--md-sys-color-on-surface)' }}>{label}</div>
                  {note && (
                    <div role="alert" style={{ fontSize: '12px', color: 'var(--md-sys-color-error)' }}>
                      {note}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  aria-label={`Change the shortcut for ${label}${current[action] ? `, now ${keyParts(current[action]).join(' ')}` : ''}`}
                  onClick={() => {
                    setProblem(null);
                    setEditing(isEditing ? null : action);
                  }}
                  style={{
                    border: `1px solid ${isEditing ? 'var(--md-sys-color-primary)' : 'transparent'}`,
                    background: isEditing ? 'var(--md-sys-color-primary-container)' : 'transparent',
                    color: isEditing ? 'var(--md-sys-color-on-primary-container)' : 'var(--md-sys-color-primary)',
                    borderRadius: '10px',
                    padding: '6px 8px',
                    minHeight: '34px',
                    display: 'flex',
                    gap: '4px',
                    alignItems: 'center',
                    font: '700 12px/1 inherit',
                    fontSize: '12px',
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  {isEditing
                    ? 'Press the keys (Esc to cancel)'
                    : current[action]
                      ? keyParts(current[action]).map((k, i) => (
                          <span key={i} style={chip}>
                            {k}
                          </span>
                        ))
                      : 'Set'}
                </button>
                {current[action] !== keys ? (
                  <button type="button" style={iconButton} title="Back to the default" aria-label={`Reset ${label}`} onClick={() => setHotkey(action, null)}>
                    <span className="material-symbols-rounded" aria-hidden="true" style={{ fontSize: '18px' }}>restart_alt</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    style={{ ...iconButton, visibility: current[action] ? 'visible' : 'hidden' }}
                    title="Remove this shortcut"
                    aria-label={`Remove the shortcut for ${label}`}
                    onClick={() => setHotkey(action, '')}
                  >
                    <span className="material-symbols-rounded" aria-hidden="true" style={{ fontSize: '18px' }}>close</span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
};
