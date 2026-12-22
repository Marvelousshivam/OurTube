/**
 * Sound: output device (desktop), the 10-band equalizer (per device) and
 * gapless playback.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { isDesktopApp } from '../../api/desktop';
import { currentDeviceMode, currentEqProfile, useSettingsStore } from '../../store/settingsStore';
import { EQ_LABELS, EQ_MAX_DB, EQ_PRESETS, autoPreampDb, isActive, type EqGains } from '../../audio/eq';
import { listOutputDevices, type OutputDevice } from '../../audio/soundSync';
import { ensureStyles } from './base/ensureStyles';
import { useModalFocus } from '../../hooks/useModalFocus';

const CSS = `
.otsd-scrim { position: fixed; inset: 0; z-index: 10000; background: rgba(0,0,0,0.55); backdrop-filter: blur(12px); display: flex; align-items: center; justify-content: center; padding: 24px; animation: m3BackdropFade 200ms ease both; }
.otsd { width: 100%; max-width: 720px; max-height: 88vh; overflow: hidden; display: flex; flex-direction: column; gap: 14px; padding: 24px 26px; border-radius: 32px;
  background: var(--md-sys-color-surface-container-high); color: var(--md-sys-color-on-surface); box-shadow: 0 24px 64px rgba(0,0,0,0.5);
  animation: m3ModalSpringIn 412ms var(--m3-spring-spatial-default) both; }
.otsd-scroll { overflow-y: auto; display: flex; flex-direction: column; gap: 24px; padding-right: 4px; }
.otsd h3 { margin: 0; font-size: 12px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: var(--md-sys-color-primary); }
.otsd-hint { font-size: 12.5px; color: var(--md-sys-color-on-surface-variant); line-height: 1.45; }
.otsd-row { display: flex; align-items: center; gap: 12px; }
.otsd-dev { width: 100%; display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-radius: 16px; border: 0; background: var(--md-sys-color-surface-container); color: inherit; font: inherit; cursor: pointer; text-align: left;
  transition: border-radius 260ms var(--m3-spring-spatial-fast), background-color 150ms ease; }
.otsd-dev:hover { background: var(--md-sys-color-surface-container-highest); }
.otsd-dev[aria-checked='true'] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); border-radius: 12px; }
.otsd-dev .material-symbols-rounded { font-size: 20px; }
.otsd-dev span.name { flex: 1; min-width: 0; font-size: 14px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.otsd-dev small { font-size: 11.5px; opacity: 0.75; font-weight: 600; }
.otsd-seg { display: inline-flex; gap: 4px; padding: 4px; border-radius: 9999px; background: var(--md-sys-color-surface-container); }
.otsd-seg button { height: 32px; padding: 0 14px; border-radius: 9999px; border: 0; background: transparent; color: var(--md-sys-color-on-surface-variant); font: inherit; font-size: 12.5px; font-weight: 700; cursor: pointer; transition: background-color 150ms ease; }
.otsd-seg button[aria-pressed='true'] { background: var(--md-sys-color-primary); color: var(--md-sys-color-on-primary); }
.otsd-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.otsd-chip { height: 32px; padding: 0 14px; border-radius: 9999px; border: 1px solid var(--md-sys-color-outline-variant); background: transparent; color: inherit; font: inherit; font-size: 12.5px; font-weight: 700; cursor: pointer; transition: border-radius 260ms var(--m3-spring-spatial-fast), background-color 150ms ease; }
.otsd-chip[aria-pressed='true'] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); border-color: transparent; border-radius: 10px; }
.otsd-chip:disabled { opacity: 0.4; cursor: default; }
.otsd-eq { position: relative; display: grid; grid-template-columns: repeat(10, 1fr); gap: 4px; padding: 14px 6px 8px; border-radius: 20px; background: var(--md-sys-color-surface-container); }
.otsd-eq[data-off='true'] { opacity: 0.5; }
.otsd-curve { position: absolute; left: 6px; right: 6px; top: 42px; height: 144px; width: calc(100% - 12px); pointer-events: none; }
.otsd-band { display: flex; flex-direction: column; align-items: center; gap: 6px; position: relative; z-index: 1; }
.otsd-band input { writing-mode: vertical-lr; direction: rtl; height: 160px; width: 28px; accent-color: var(--md-sys-color-primary); cursor: pointer; margin: 0; }
.otsd-band .db { font-size: 11px; font-weight: 800; font-variant-numeric: tabular-nums; color: var(--md-sys-color-on-surface); min-height: 14px; }
.otsd-band .hz { font-size: 11px; font-weight: 600; color: var(--md-sys-color-on-surface-variant); }
.otsd-switch { width: 52px; height: 32px; flex-shrink: 0; border-radius: 16px; border: 2px solid var(--md-sys-color-outline); background: var(--md-sys-color-surface-container-highest); position: relative; cursor: pointer; padding: 0; transition: background-color 200ms ease, border-color 200ms ease; }
.otsd-switch::after { content: ''; position: absolute; top: 6px; left: 6px; width: 16px; height: 16px; border-radius: 50%; background: var(--md-sys-color-outline); transition: left 300ms var(--m3-spring-spatial-fast), width 200ms ease, height 200ms ease, top 200ms ease, background-color 200ms ease; }
.otsd-switch[aria-checked='true'] { background: var(--md-sys-color-primary); border-color: var(--md-sys-color-primary); }
.otsd-switch[aria-checked='true']::after { left: 22px; top: 2px; width: 24px; height: 24px; background: var(--md-sys-color-on-primary); }
.otsd-switch:disabled { opacity: 0.4; cursor: default; }
.otsd-icon { width: 40px; height: 40px; border-radius: 20px; border: 0; background: transparent; color: inherit; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
.otsd-icon:hover { background: color-mix(in srgb, var(--md-sys-color-on-surface) 9%, transparent); }
`;

const Switch: React.FC<{ checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }> = ({
  checked,
  onChange,
  label,
  disabled
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    className="otsd-switch"
    onClick={() => onChange(!checked)}
  />
);

/** A smooth line through the band gains, drawn behind the sliders. */
const Curve: React.FC<{ gains: readonly number[] }> = ({ gains }) => {
  const w = 1000;
  const h = 100;
  const pts = gains.map((g, i) => [((i + 0.5) / gains.length) * w, h / 2 - (g / EQ_MAX_DB) * (h / 2) * 0.92] as const);
  let d = `M0 ${pts[0][1]} L${pts[0][0]} ${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[Math.max(0, i - 1)];
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[i + 1];
    const [x3, y3] = pts[Math.min(pts.length - 1, i + 2)];
    // Catmull-Rom to Bezier.
    d += ` C${x1 + (x2 - x0) / 6} ${y1 + (y2 - y0) / 6} ${x2 - (x3 - x1) / 6} ${y2 - (y3 - y1) / 6} ${x2} ${y2}`;
  }
  d += ` L${w} ${pts[pts.length - 1][1]}`;
  return (
    <svg className="otsd-curve" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
      <line x1="0" x2={w} y1={h / 2} y2={h / 2} stroke="var(--md-sys-color-outline-variant)" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeDasharray="4 6" />
      <path d={`${d} L${w} ${h} L0 ${h} Z`} fill="color-mix(in srgb, var(--md-sys-color-primary) 12%, transparent)" />
      <path d={d} fill="none" stroke="var(--md-sys-color-primary)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
};

export const SoundSheet: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const dialogRef = useModalFocus<HTMLDivElement>();
  ensureStyles('otsd-sound', CSS);
  const desktop = isDesktopApp();
  const outputDeviceId = useSettingsStore((s) => s.outputDeviceId);
  const gapless = useSettingsStore((s) => s.gapless);
  const profile = useSettingsStore((s) => currentEqProfile(s));
  const mode = useSettingsStore((s) => currentDeviceMode(s));
  const { setOutputDevice, setDeviceMode, setEqProfile, setGapless } = useSettingsStore.getState();
  const [devices, setDevices] = useState<OutputDevice[] | null>(null);

  const refresh = () => {
    setDevices(null);
    void listOutputDevices().then(setDevices);
  };
  useEffect(() => {
    if (desktop) refresh();
    else setDevices([]);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const defaultDevice = devices?.find((d) => d.isDefault);
  const chosen = devices?.find((d) => d.id === outputDeviceId);
  const deviceLabel = outputDeviceId ? chosen?.name ?? 'Chosen device' : `Windows default${defaultDevice ? ` (${defaultDevice.name})` : ''}`;
  const preamp = useMemo(() => autoPreampDb(profile.gains), [profile.gains]);

  const setBand = (i: number, value: number) => {
    const gains = [...profile.gains] as EqGains;
    gains[i] = Math.round(value * 2) / 2;
    setEqProfile({ enabled: true, preset: 'custom', gains });
  };

  return createPortal(
    <div className="otsd-scrim" onClick={onClose}>
      <div ref={dialogRef} className="otsd" role="dialog" aria-modal="true" aria-label="Sound" onClick={(e) => e.stopPropagation()}>
        <div className="otsd-row">
          <div style={{ flex: 1 }}>
            <h2 style={{ margin: 0, fontSize: '24px', fontWeight: 800 }}>Sound</h2>
            <div className="otsd-hint">Output, equalizer and how songs join</div>
          </div>
          <button type="button" className="otsd-icon" onClick={onClose} aria-label="Close">
            <span className="material-symbols-rounded" aria-hidden="true">close</span>
          </button>
        </div>

        <div className="otsd-scroll">
          {desktop && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div className="otsd-row">
                <h3 style={{ flex: 1 }}>Output</h3>
                <button type="button" className="otsd-icon" onClick={refresh} aria-label="Refresh devices" title="Refresh devices">
                  <span className="material-symbols-rounded" aria-hidden="true" style={{ fontSize: '20px' }}>refresh</span>
                </button>
              </div>
              <div role="radiogroup" aria-label="Output device" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <button type="button" role="radio" aria-checked={outputDeviceId === null} className="otsd-dev" onClick={() => setOutputDevice(null)}>
                  <span className="material-symbols-rounded" aria-hidden="true">settings_suggest</span>
                  <span className="name">Windows default</span>
                  {defaultDevice && <small>{defaultDevice.name}</small>}
                </button>
                {devices === null && <div className="otsd-hint">Looking for devices…</div>}
                {devices?.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    role="radio"
                    aria-checked={outputDeviceId === d.id}
                    className="otsd-dev"
                    onClick={() => setOutputDevice(d.id)}
                  >
                    <span className="material-symbols-rounded" aria-hidden="true">{/head|ear|airpod|bud/i.test(d.name) ? 'headphones' : 'speaker'}</span>
                    <span className="name">{d.name}</span>
                    {d.isDefault && <small>default</small>}
                  </button>
                ))}
                {outputDeviceId && devices && !chosen && (
                  <div className="otsd-hint">The chosen device isn’t connected. Music plays on the Windows default until it’s back.</div>
                )}
              </div>
              <div className="otsd-row" style={{ flexWrap: 'wrap' }}>
                <div className="otsd-seg" role="group" aria-label="Output mode">
                  <button type="button" aria-pressed={mode === 'exclusive'} onClick={() => setDeviceMode(outputDeviceId, 'exclusive')}>
                    Exclusive
                  </button>
                  <button type="button" aria-pressed={mode === 'shared'} onClick={() => setDeviceMode(outputDeviceId, 'shared')}>
                    Shared
                  </button>
                </div>
                <div className="otsd-hint" style={{ flex: 1, minWidth: '220px' }}>
                  {mode === 'exclusive'
                    ? 'Bit-perfect: lossless plays untouched at its own rate, and other apps can’t use this device meanwhile.'
                    : 'Mixed with other apps through Windows at the device’s rate.'}
                </div>
              </div>
              {outputDeviceId && (
                <div className="otsd-hint">
                  With a device picked, all music plays through OurTube’s own audio engine (the app window can only play to the Windows default).
                </div>
              )}
            </section>
          )}

          <section style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div className="otsd-row">
              <div style={{ flex: 1 }}>
                <h3>Equalizer</h3>
                <div className="otsd-hint" style={{ marginTop: '3px' }}>
                  {desktop ? `For ${deviceLabel}.` : 'Works in the desktop app. Browsers don’t let sites process YouTube’s audio.'}
                  {isActive(profile) && preamp < 0 ? ` Volume lowered ${Math.abs(preamp)} dB so boosts don’t distort.` : ''}
                </div>
              </div>
              <Switch
                checked={profile.enabled}
                disabled={!desktop}
                label="Equalizer"
                onChange={(enabled) => setEqProfile({ ...profile, enabled })}
              />
            </div>
            <div className="otsd-chips" role="group" aria-label="Presets">
              {EQ_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="otsd-chip"
                  disabled={!desktop}
                  aria-pressed={profile.enabled && profile.preset === p.id}
                  onClick={() => setEqProfile({ enabled: p.id !== 'flat' || profile.enabled, preset: p.id, gains: [...p.gains] as EqGains })}
                >
                  {p.name}
                </button>
              ))}
            </div>
            <div className="otsd-eq" data-off={!profile.enabled}>
              <Curve gains={profile.gains} />
              {profile.gains.map((g, i) => (
                <label key={i} className="otsd-band">
                  <span className="db">{g > 0 ? `+${g}` : g}</span>
                  <input
                    type="range"
                    min={-EQ_MAX_DB}
                    max={EQ_MAX_DB}
                    step={0.5}
                    value={g}
                    disabled={!desktop}
                    aria-label={`${EQ_LABELS[i]} Hz`}
                    aria-valuetext={`${g} dB`}
                    onChange={(e) => setBand(i, Number(e.target.value))}
                    onDoubleClick={() => setBand(i, 0)}
                  />
                  <span className="hz">{EQ_LABELS[i]}</span>
                </label>
              ))}
            </div>
            {desktop && isActive(profile) && (
              <div className="otsd-hint">
                While the equalizer is on, lossless still plays at full resolution, but it isn’t bit-perfect (the badge shows “EQ”).
              </div>
            )}
          </section>

          <section style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <h3>Playback</h3>
            <div className="otsd-row">
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: '14px', fontWeight: 700 }}>Gapless playback</div>
                <div className="otsd-hint">
                  Songs join with no silence: the next one is prepared before this one ends. Through OurTube’s audio engine the join
                  is sample-exact when both songs share a sample rate. Replaces the fade-out between songs.
                </div>
              </div>
              <Switch checked={gapless} onChange={setGapless} label="Gapless playback" />
            </div>
          </section>
        </div>
      </div>
    </div>,
    document.body
  );
};
