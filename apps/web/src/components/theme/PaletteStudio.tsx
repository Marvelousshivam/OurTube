/**
 * Theme Studio: picks and edits the whole theme bundle (presets, colour
 * source, scheme, contrast, shape, type, motion, surface, icons) and shares
 * themes as JSON files. Still exported as PaletteStudio for its callers.
 */
import React, { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { APP_PALETTES, PALETTE_CATEGORIES, AppPalette, PaletteStyle } from '../../theme/ColorPalettes';
import { useSettingsStore, ThemeMode } from '../../store/settingsStore';
import {
  THEME_PRESETS,
  exportBundle,
  importBundle,
  type ColorSource,
  type ContrastLevel,
  type MotionPersonality,
  type ShapeFamily,
  type SurfaceTreatment,
  type ThemeBundle,
  type TypePairing,
  type WindowMaterial
} from '../../theme/themeBundle';
import { accentAvailable, isDarkMode, previewSwatches, windowMaterialAvailable } from '../../theme/themeEngine';
import { M3_SPRINGS, springToLinear, springDurationMs, type SpringSpec } from '../../theme/motion';
import { useModalFocus } from '../../hooks/useModalFocus';

interface PaletteStudioProps {
  onClose: () => void;
}

const SCHEMES: { id: PaletteStyle; label: string; desc: string }[] = [
  { id: 'TONAL_SPOT', label: 'Tonal Spot', desc: 'Balanced default Material You tone' },
  { id: 'EXPRESSIVE', label: 'Expressive', desc: 'Higher chroma with complementary accents' },
  { id: 'VIBRANT', label: 'Vibrant', desc: 'Maximum saturation' },
  { id: 'CONTENT', label: 'Content', desc: 'Stays closest to the artwork colour' },
  { id: 'NEUTRAL', label: 'Neutral', desc: 'Low chroma, nearly grey' },
  { id: 'FRUIT_SALAD', label: 'Fruit Salad', desc: 'Playful multi-hue variation' },
  { id: 'MONOCHROME', label: 'Monochrome', desc: 'Pure greyscale' }
];

const SHAPES: { id: ShapeFamily; label: string; css: string }[] = [
  { id: 'round', label: 'Round', css: 'round' },
  { id: 'squircle', label: 'Squircle', css: 'squircle' },
  { id: 'cut', label: 'Cut corners', css: 'bevel' },
  { id: 'scoop', label: 'Scooped art', css: 'scoop' }
];

const TYPES: { id: TypePairing; label: string; display: string; body: string; stretch: string }[] = [
  { id: 'expressive', label: 'Expressive', display: "'Roboto Flex'", body: "'Plus Jakarta Sans'", stretch: '100%' },
  { id: 'clean', label: 'Clean', display: "'Figtree'", body: "'Figtree'", stretch: '100%' },
  { id: 'editorial', label: 'Editorial', display: "'Playfair Display', serif", body: "'Plus Jakarta Sans'", stretch: '100%' },
  { id: 'condensed', label: 'Condensed', display: "'Roboto Flex'", body: "'Roboto Flex'", stretch: '75%' },
  { id: 'retro', label: 'Retro', display: "'Roboto Flex'", body: "'Plus Jakarta Sans'", stretch: '112%' }
];

const MOTIONS: { id: MotionPersonality; label: string; desc: string; spec: SpringSpec }[] = [
  { id: 'playful', label: 'Playful', desc: 'Springs overshoot and settle', spec: M3_SPRINGS['spatial-default'] },
  { id: 'calm', label: 'Calm', desc: 'Nothing bounces', spec: { stiffness: 380, dampingRatio: 1 } },
  { id: 'snappy', label: 'Snappy', desc: '30% stiffer', spec: { stiffness: 494, dampingRatio: 0.8 } },
  { id: 'reduced', label: 'Reduced', desc: 'Quick and still', spec: { stiffness: 760, dampingRatio: 1 } }
];

const SURFACES: { id: SurfaceTreatment; label: string; desc: string }[] = [
  { id: 'tonal', label: 'Tonal', desc: 'Flat tonal surfaces' },
  { id: 'mesh', label: 'Mesh', desc: 'A slow colour field behind the app' },
  { id: 'frosted', label: 'Frosted', desc: 'See-through glass surfaces' },
  { id: 'grain', label: 'Paper grain', desc: 'A fine paper texture' },
  { id: 'brushed', label: 'Brushed', desc: 'Brushed-metal lines' }
];

const SOURCES: { id: ColorSource; label: string; icon: string }[] = [
  { id: 'artwork', label: 'Artwork', icon: 'album' },
  { id: 'seed', label: 'Fixed colour', icon: 'palette' },
  { id: 'accent', label: 'Windows accent', icon: 'desktop_windows' }
];

const cornerShapeSupported =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('corner-shape', 'squircle');

const label: React.CSSProperties = {
  fontSize: '12px',
  fontWeight: 800,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--md-sys-color-primary)'
};

const Section: React.FC<{ title: string; hint?: string; children: React.ReactNode }> = ({ title, hint, children }) => (
  <section style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
    <div>
      <div style={label}>{title}</div>
      {hint && (
        <div style={{ fontSize: '12px', marginTop: '3px', color: 'var(--md-sys-color-on-surface-variant)' }}>{hint}</div>
      )}
    </div>
    {children}
  </section>
);

function Segmented<T extends string>({
  value,
  options,
  onChange
}: {
  value: T;
  options: { id: T; label: string; icon?: string; disabled?: boolean; title?: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
      {options.map((o) => {
        const on = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            disabled={o.disabled}
            title={o.title}
            onClick={() => onChange(o.id)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '8px 14px',
              borderRadius: on ? '12px' : '9999px',
              border: '1px solid var(--md-sys-color-outline-variant)',
              cursor: o.disabled ? 'not-allowed' : 'pointer',
              opacity: o.disabled ? 0.45 : 1,
              fontSize: '13px',
              fontWeight: 700,
              backgroundColor: on ? 'var(--md-sys-color-primary)' : 'var(--md-sys-color-surface-container)',
              color: on ? 'var(--md-sys-color-on-primary)' : 'var(--md-sys-color-on-surface)',
              transition: 'border-radius 260ms var(--m3-spring-spatial-fast), background-color 200ms ease'
            }}
          >
            {o.icon && (
              <span className="material-symbols-rounded" aria-hidden="true" style={{ fontSize: '17px' }}>
                {o.icon}
              </span>
            )}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

const Tile: React.FC<{
  selected: boolean;
  onClick: () => void;
  title?: string;
  children: React.ReactNode;
}> = ({ selected, onClick, title, children }) => (
  <button
    type="button"
    onClick={onClick}
    title={title}
    style={{
      textAlign: 'left',
      padding: '12px',
      borderRadius: selected ? '16px' : '20px',
      cursor: 'pointer',
      backgroundColor: selected ? 'var(--md-sys-color-primary-container)' : 'var(--md-sys-color-surface-container)',
      color: selected ? 'var(--md-sys-color-on-primary-container)' : 'var(--md-sys-color-on-surface)',
      border: selected ? '2px solid var(--md-sys-color-primary)' : '2px solid transparent',
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
      transition: 'border-radius 260ms var(--m3-spring-spatial-fast), background-color 200ms ease',
      font: 'inherit'
    }}
  >
    {children}
  </button>
);

const MotionDemo: React.FC<{ spec: SpringSpec; play: number }> = ({ spec, play }) => {
  const easing = useMemo(() => springToLinear(spec), [spec]);
  const ms = useMemo(() => springDurationMs(spec), [spec]);
  return (
    <div
      style={{
        position: 'relative',
        height: '14px',
        borderRadius: '7px',
        background: 'color-mix(in srgb, currentColor 12%, transparent)'
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: '2px',
          left: play % 2 ? 'calc(100% - 12px)' : '2px',
          width: '10px',
          height: '10px',
          borderRadius: '50%',
          background: 'var(--md-sys-color-primary)',
          transition: `left ${ms}ms ${easing}`
        }}
      />
    </div>
  );
};

export const PaletteStudio: React.FC<PaletteStudioProps> = ({ onClose }) => {
  const dialogRef = useModalFocus<HTMLDivElement>();
  const {
    themeBundle: bundle,
    themeMode,
    selectedPaletteId,
    setThemeMode,
    updateThemeBundle,
    applyThemePreset,
    setThemeBundle,
    setSelectedPaletteId
  } = useSettingsStore();
  const [category, setCategory] = useState<string>('All');
  const [motionPlays, setMotionPlays] = useState<Record<string, number>>({});
  const [message, setMessage] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dark = isDarkMode(themeMode);

  const set = (patch: Partial<ThemeBundle>) => {
    setMessage(null);
    updateThemeBundle(patch);
  };

  const palettes = category === 'All' ? APP_PALETTES : APP_PALETTES.filter((p) => p.category === category);

  const onExport = () => {
    const blob = new Blob([exportBundle(bundle)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ourtube-theme-${bundle.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'custom'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const onImport = async (file: File | undefined) => {
    if (!file) return;
    try {
      const next = importBundle(await file.text(), bundle);
      setThemeBundle({ ...next, name: next.name === 'Custom' ? file.name.replace(/\.json$/i, '') : next.name });
      setMessage(`Imported “${next.name}”.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Couldn't read that theme.");
    }
  };

  const materialOk = windowMaterialAvailable();

  // Rendered into <body>: opened from a page with an animated (transformed)
  // ancestor, a fixed overlay would otherwise be placed inside that page and
  // fall behind the floating player and dock.
  return createPortal(
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.6)',
        backdropFilter: 'blur(16px)',
        zIndex: 10000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        animation: 'm3BackdropFade 200ms ease both'
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Theme Studio"
        style={{
          width: '100%',
          maxWidth: '860px',
          maxHeight: '88vh',
          backgroundColor: 'var(--md-sys-color-surface-container-high)',
          borderRadius: '32px',
          padding: '26px 28px',
          boxShadow: '0 24px 64px rgba(0,0,0,0.5)',
          border: '1px solid var(--md-sys-color-outline-variant)',
          display: 'flex',
          flexDirection: 'column',
          gap: '18px',
          color: 'var(--md-sys-color-on-surface)',
          overflow: 'hidden',
          animation: 'm3ModalSpringIn 412ms var(--m3-spring-spatial-default) both'
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
          <div>
            <h2 style={{ fontSize: '26px', fontWeight: 800, margin: 0 }}>Theme Studio</h2>
            <p style={{ fontSize: '13px', margin: '4px 0 0 0', color: 'var(--md-sys-color-on-surface-variant)' }}>
              {bundle.presetId === 'custom' ? 'Custom theme' : bundle.name} · colour, shape, type, motion and surface
            </p>
          </div>
          <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
            <button type="button" onClick={() => fileRef.current?.click()} style={smallButton} title="Import a theme file">
              <span className="material-symbols-rounded" aria-hidden="true" style={{ fontSize: '18px' }}>file_open</span>
              Import
            </button>
            <button type="button" onClick={onExport} style={smallButton} title="Save this theme as a file">
              <span className="material-symbols-rounded" aria-hidden="true" style={{ fontSize: '18px' }}>ios_share</span>
              Export
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              onChange={(e) => {
                void onImport(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'inherit', padding: '6px' }}
            >
              <span className="material-symbols-rounded" aria-hidden="true">close</span>
            </button>
          </div>
        </div>

        {message && (
          <div
            role="status"
            style={{
              fontSize: '13px',
              padding: '8px 12px',
              borderRadius: '12px',
              background: 'var(--md-sys-color-secondary-container)',
              color: 'var(--md-sys-color-on-secondary-container)'
            }}
          >
            {message}
          </div>
        )}

        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '26px', paddingRight: '6px' }}>
          <Section title="Themes">
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: '10px' }}>
              {THEME_PRESETS.map((preset) => {
                const swatches = previewSwatches(
                  { presetId: preset.id, name: preset.name, ...preset.bundle },
                  preset.mode ? preset.mode !== 'light' : dark
                );
                return (
                  <Tile
                    key={preset.id}
                    selected={bundle.presetId === preset.id}
                    onClick={() => {
                      setMessage(null);
                      applyThemePreset(preset.id);
                    }}
                    title={preset.description}
                  >
                    <div style={{ display: 'flex', height: '28px', borderRadius: '10px', overflow: 'hidden' }}>
                      {swatches.map((c, i) => (
                        <div key={i} style={{ flex: 1, background: c }} />
                      ))}
                    </div>
                    <div style={{ fontSize: '14px', fontWeight: 800 }}>{preset.name}</div>
                    <div style={{ fontSize: '11.5px', opacity: 0.8, lineHeight: 1.35 }}>{preset.description}</div>
                  </Tile>
                );
              })}
            </div>
          </Section>

          <Section title="Mode">
            <Segmented<ThemeMode>
              value={themeMode}
              onChange={setThemeMode}
              options={[
                { id: 'system', label: 'System', icon: 'settings_brightness' },
                { id: 'light', label: 'Light', icon: 'light_mode' },
                { id: 'dark', label: 'Dark', icon: 'dark_mode' },
                { id: 'amoled', label: 'AMOLED', icon: 'contrast' }
              ]}
            />
          </Section>

          <Section
            title="Colour source"
            hint={
              bundle.colorSource === 'artwork'
                ? 'Colours follow the album art. The palette below is used while nothing is playing.'
                : bundle.colorSource === 'accent'
                  ? 'Colours follow your Windows accent colour and update when it changes.'
                  : 'Colours stay on the palette you pick below.'
            }
          >
            <Segmented<ColorSource>
              value={bundle.colorSource}
              onChange={(colorSource) => set({ colorSource })}
              options={SOURCES.map((s) => ({
                ...s,
                disabled: s.id === 'accent' && !accentAvailable(),
                title: s.id === 'accent' && !accentAvailable() ? 'Only in the desktop app' : undefined
              }))}
            />
          </Section>

          <Section title="Scheme">
            <Segmented<PaletteStyle>
              value={bundle.scheme}
              onChange={(scheme) => set({ scheme })}
              options={SCHEMES.map((s) => ({ id: s.id, label: s.label, title: s.desc }))}
            />
          </Section>

          <Section title="Contrast" hint="Medium and High raise text contrast towards 7:1.">
            <Segmented<ContrastLevel>
              value={bundle.contrast}
              onChange={(contrast) => set({ contrast })}
              options={[
                { id: 'standard', label: 'Standard' },
                { id: 'medium', label: 'Medium' },
                { id: 'high', label: 'High' }
              ]}
            />
          </Section>

          <Section title="Shape" hint={cornerShapeSupported ? undefined : 'This browser draws every shape as round.'}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '10px' }}>
              {SHAPES.map((s) => (
                <Tile key={s.id} selected={bundle.shape === s.id} onClick={() => set({ shape: s.id })}>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <div
                      style={{
                        width: '34px',
                        height: '34px',
                        borderRadius: '12px',
                        background: 'var(--md-sys-color-primary)',
                        ...({ cornerShape: s.id === 'scoop' ? 'squircle' : s.css } as React.CSSProperties)
                      }}
                    />
                    <div
                      style={{
                        width: '46px',
                        height: '34px',
                        borderRadius: '14px',
                        background: 'var(--md-sys-color-tertiary)',
                        ...({ cornerShape: s.css } as React.CSSProperties)
                      }}
                    />
                  </div>
                  <span style={{ fontSize: '13px', fontWeight: 700 }}>{s.label}</span>
                </Tile>
              ))}
            </div>
          </Section>

          <Section title="Type">
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: '10px' }}>
              {TYPES.map((t) => (
                <Tile key={t.id} selected={bundle.type === t.id} onClick={() => set({ type: t.id })}>
                  <span
                    style={{
                      fontFamily: t.display,
                      fontStretch: t.stretch,
                      fontWeight: 800,
                      fontSize: '28px',
                      lineHeight: 1
                    }}
                  >
                    Aa
                  </span>
                  <span style={{ fontFamily: t.body, fontSize: '13px', fontWeight: 600 }}>{t.label}</span>
                </Tile>
              ))}
            </div>
          </Section>

          <Section title="Motion" hint="Click a card to see how it moves.">
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '10px' }}>
              {MOTIONS.map((m) => (
                <Tile
                  key={m.id}
                  selected={bundle.motion === m.id}
                  onClick={() => {
                    setMotionPlays((p) => ({ ...p, [m.id]: (p[m.id] ?? 0) + 1 }));
                    set({ motion: m.id });
                  }}
                >
                  <MotionDemo spec={m.spec} play={motionPlays[m.id] ?? 0} />
                  <span style={{ fontSize: '13px', fontWeight: 700 }}>{m.label}</span>
                  <span style={{ fontSize: '11.5px', opacity: 0.8 }}>{m.desc}</span>
                </Tile>
              ))}
            </div>
          </Section>

          <Section title="Surface">
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: '10px' }}>
              {SURFACES.map((s) => (
                <Tile key={s.id} selected={bundle.surface === s.id} onClick={() => set({ surface: s.id })}>
                  <div style={{ height: '34px', borderRadius: '10px', overflow: 'hidden', ...surfacePreview(s.id) }} />
                  <span style={{ fontSize: '13px', fontWeight: 700 }}>{s.label}</span>
                  <span style={{ fontSize: '11.5px', opacity: 0.8 }}>{s.desc}</span>
                </Tile>
              ))}
            </div>
            {bundle.surface === 'frosted' && accentAvailable() && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <span style={{ fontSize: '13px', fontWeight: 700 }}>Behind the window</span>
                <Segmented<WindowMaterial>
                  value={bundle.windowMaterial}
                  onChange={(windowMaterial) => set({ windowMaterial })}
                  options={[
                    { id: 'none', label: 'Nothing' },
                    { id: 'mica', label: 'Mica', disabled: !materialOk, title: materialOk ? undefined : 'Needs Windows 11' },
                    { id: 'acrylic', label: 'Acrylic', disabled: !materialOk, title: materialOk ? undefined : 'Needs Windows 11' }
                  ]}
                />
              </div>
            )}
          </Section>

          <Section title="Icons and details">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '16px', alignItems: 'center' }}>
              <Segmented<'outlined' | 'filled'>
                value={bundle.icons}
                onChange={(icons) => set({ icons })}
                options={[
                  { id: 'outlined', label: 'Outlined', icon: 'favorite' },
                  { id: 'filled', label: 'Filled', icon: 'favorite' }
                ]}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 600 }}>
                Icon weight
                <input
                  type="range"
                  min={200}
                  max={700}
                  step={100}
                  value={bundle.iconWeight}
                  onChange={(e) => set({ iconWeight: Number(e.target.value) })}
                  style={{ accentColor: 'var(--md-sys-color-primary)' }}
                />
                <span style={{ fontVariantNumeric: 'tabular-nums', width: '28px' }}>{bundle.iconWeight}</span>
              </label>
              <Toggle label="Glow" checked={bundle.glow} onChange={(glow) => set({ glow })} />
              <Toggle label="Heavier text" checked={bundle.heavyText} onChange={(heavyText) => set({ heavyText })} />
            </div>
          </Section>

          <Section
            title="Palette"
            hint={
              bundle.colorSource === 'seed'
                ? 'The fixed colour for this theme.'
                : bundle.colorSource === 'artwork'
                  ? 'Used while nothing is playing.'
                  : 'Used when the accent colour can’t be read.'
            }
          >
            <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: '4px' }}>
              {['All', ...PALETTE_CATEGORIES].map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  style={{
                    padding: '6px 14px',
                    borderRadius: '9999px',
                    border: '1px solid var(--md-sys-color-outline-variant)',
                    backgroundColor: category === cat ? 'var(--md-sys-color-primary-container)' : 'transparent',
                    color: category === cat ? 'var(--md-sys-color-on-primary-container)' : 'var(--md-sys-color-on-surface)',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                >
                  {cat}
                </button>
              ))}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '10px' }}>
              {palettes.map((pal: AppPalette) => (
                <Tile
                  key={pal.id}
                  selected={pal.id === selectedPaletteId && bundle.seed.toUpperCase() === pal.seedPrimary.toUpperCase()}
                  onClick={() => setSelectedPaletteId(pal.id)}
                >
                  <span style={{ fontSize: '13px', fontWeight: 700 }}>{pal.name}</span>
                  <div style={{ display: 'flex', height: '20px', borderRadius: '8px', overflow: 'hidden' }}>
                    <div style={{ flex: 1, backgroundColor: pal.seedPrimary }} />
                    <div style={{ flex: 1, backgroundColor: pal.seedSecondary }} />
                    <div style={{ flex: 1, backgroundColor: pal.seedTertiary }} />
                  </div>
                </Tile>
              ))}
            </div>
          </Section>
        </div>
      </div>
    </div>,
    document.body
  );
};

const smallButton: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '7px 12px',
  borderRadius: '9999px',
  border: '1px solid var(--md-sys-color-outline-variant)',
  background: 'var(--md-sys-color-surface-container)',
  color: 'var(--md-sys-color-on-surface)',
  fontSize: '12.5px',
  fontWeight: 700,
  cursor: 'pointer'
};

const Toggle: React.FC<{ label: string; checked: boolean; onChange: (v: boolean) => void }> = ({
  label: text,
  checked,
  onChange
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: '8px',
      background: 'transparent',
      border: 'none',
      color: 'inherit',
      fontSize: '13px',
      fontWeight: 600,
      cursor: 'pointer',
      padding: 0
    }}
  >
    <span
      style={{
        width: '40px',
        height: '24px',
        borderRadius: '12px',
        position: 'relative',
        background: checked ? 'var(--md-sys-color-primary)' : 'var(--md-sys-color-surface-container-highest)',
        border: checked ? 'none' : '2px solid var(--md-sys-color-outline)',
        boxSizing: 'border-box',
        transition: 'background-color 200ms ease'
      }}
    >
      <span
        style={{
          position: 'absolute',
          top: checked ? '4px' : '4px',
          left: checked ? '20px' : '4px',
          width: checked ? '16px' : '12px',
          height: checked ? '16px' : '12px',
          marginTop: checked ? 0 : '0px',
          borderRadius: '50%',
          background: checked ? 'var(--md-sys-color-on-primary)' : 'var(--md-sys-color-outline)',
          transition: 'left 300ms var(--m3-spring-spatial-fast), width 200ms ease, height 200ms ease'
        }}
      />
    </span>
    {text}
  </button>
);

function surfacePreview(id: SurfaceTreatment): React.CSSProperties {
  switch (id) {
    case 'mesh':
      return {
        background:
          'radial-gradient(60% 80% at 20% 30%, var(--md-sys-color-primary-container), transparent 70%), radial-gradient(60% 80% at 80% 70%, var(--md-sys-color-tertiary-container), transparent 70%), var(--md-sys-color-surface)'
      };
    case 'frosted':
      return {
        background:
          'linear-gradient(135deg, color-mix(in srgb, var(--md-sys-color-surface-container-highest) 60%, transparent), color-mix(in srgb, var(--md-sys-color-surface-container) 40%, transparent)), radial-gradient(70% 90% at 30% 40%, var(--md-sys-color-primary), transparent 70%)',
        backdropFilter: 'blur(6px)'
      };
    case 'grain':
      return {
        background: 'var(--md-sys-color-surface-container-highest)',
        backgroundImage:
          "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='80' height='80'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='0.35'/%3E%3C/svg%3E\")"
      };
    case 'brushed':
      return {
        background:
          'repeating-linear-gradient(0deg, rgba(255,255,255,0.06) 0 1px, transparent 1px 3px), linear-gradient(100deg, var(--md-sys-color-surface-container-high), var(--md-sys-color-surface-container-highest), var(--md-sys-color-surface-container-high))'
      };
    default:
      return { background: 'var(--md-sys-color-surface-container-highest)' };
  }
}
