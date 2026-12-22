/**
 * Lyric card: the picked lines drawn as an image with the song's artwork,
 * title and artist, to copy or save. Drawn on a canvas at full resolution
 * (1080 px wide) and previewed scaled down.
 */
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { TrackMetadata } from '../../types';
import { sizedArtwork } from '../../api/artworkService';
import { useModalFocus } from '../../hooks/useModalFocus';

type Shape = 'portrait' | 'square' | 'story';
type Look = 'artwork' | 'colour';

const SIZES: Record<Shape, [number, number]> = {
  portrait: [1080, 1350],
  square: [1080, 1080],
  story: [1080, 1920]
};

interface Props {
  track: TrackMetadata;
  lines: string[];
  onClose: () => void;
}

function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      out.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) out.push(line);
  return out;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) t = t.slice(0, -1);
  return `${t}…`;
}

async function draw(
  canvas: HTMLCanvasElement,
  track: TrackMetadata,
  lines: string[],
  shape: Shape,
  look: Look,
  art: HTMLImageElement | null
) {
  const [W, H] = SIZES[shape];
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const display = cssVar('--font-display', "'Roboto Flex', sans-serif");
  const body = cssVar('--font-sans', "'Plus Jakarta Sans', sans-serif");
  try {
    await Promise.all([document.fonts.load(`800 72px ${display}`), document.fonts.load(`600 30px ${body}`)]);
  } catch {
    /* draw with whatever is loaded */
  }

  // Background
  const c1 = cssVar('--md-sys-color-primary-container', '#23477c');
  const c2 = cssVar('--md-sys-color-tertiary-container', '#573e5e');
  const c3 = cssVar('--md-sys-color-surface-container-lowest', '#0c0e13');
  if (look === 'artwork' && art) {
    const scale = Math.max(W / art.width, H / art.height) * 1.3;
    const aw = art.width * scale;
    const ah = art.height * scale;
    ctx.filter = 'blur(70px) saturate(1.4) brightness(0.55)';
    ctx.drawImage(art, (W - aw) / 2, (H - ah) / 2, aw, ah);
    ctx.filter = 'none';
  } else {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, c1);
    g.addColorStop(0.55, c2);
    g.addColorStop(1, c3);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
  const shade = ctx.createLinearGradient(0, 0, 0, H);
  shade.addColorStop(0, 'rgba(0,0,0,0.15)');
  shade.addColorStop(1, 'rgba(0,0,0,0.45)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, W, H);

  const pad = 96;
  // Header: artwork, title, artist
  const thumb = 200;
  if (art) {
    ctx.save();
    roundRect(ctx, pad, pad, thumb, thumb, 32);
    ctx.clip();
    const s = Math.max(thumb / art.width, thumb / art.height);
    ctx.drawImage(art, pad + (thumb - art.width * s) / 2, pad + (thumb - art.height * s) / 2, art.width * s, art.height * s);
    ctx.restore();
  }
  const textX = art ? pad + thumb + 36 : pad;
  const textW = W - textX - pad;
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `800 52px ${display}`;
  ctx.fillText(ellipsize(ctx, track.title, textW), textX, pad + 88);
  ctx.globalAlpha = 0.78;
  ctx.font = `600 34px ${body}`;
  ctx.fillText(ellipsize(ctx, track.artist, textW), textX, pad + 142);
  ctx.globalAlpha = 1;

  // The lines, as large as fits.
  const top = pad + thumb + 90;
  const bottom = H - pad - 90;
  const maxW = W - pad * 2;
  let size = 84;
  let wrapped: string[] = [];
  for (; size >= 40; size -= 4) {
    ctx.font = `800 ${size}px ${display}`;
    wrapped = lines.flatMap((l, i) => [...wrap(ctx, l, maxW), ...(i < lines.length - 1 ? [''] : [])]);
    const height = wrapped.reduce((h, l) => h + (l ? size * 1.18 : size * 0.45), 0);
    if (height <= bottom - top) break;
  }
  const blockH = wrapped.reduce((h, l) => h + (l ? size * 1.18 : size * 0.45), 0);
  let y = top + Math.max(0, (bottom - top - blockH) / 2) + size;
  ctx.font = `800 ${size}px ${display}`;
  ctx.shadowColor = 'rgba(0,0,0,0.25)';
  ctx.shadowBlur = 24;
  for (const l of wrapped) {
    if (l) {
      ctx.fillText(l, pad, y);
      y += size * 1.18;
    } else {
      y += size * 0.45;
    }
  }
  ctx.shadowBlur = 0;

  // Footer mark
  ctx.globalAlpha = 0.7;
  ctx.font = `700 30px ${body}`;
  ctx.fillText('♪  OurTube', pad, H - pad + 8);
  ctx.globalAlpha = 1;
}

export const LyricCardModal: React.FC<Props> = ({ track, lines, onClose }) => {
  const dialogRef = useModalFocus<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [shape, setShape] = useState<Shape>('portrait');
  const [look, setLook] = useState<Look>('artwork');
  const [art, setArt] = useState<HTMLImageElement | null | undefined>(undefined);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    loadImage(sizedArtwork(track.highResThumbnailUrl || track.thumbnailUrl, 720)).then((img) => alive && setArt(img));
    return () => {
      alive = false;
    };
  }, [track]);

  useEffect(() => {
    if (art === undefined || !canvasRef.current) return;
    void draw(canvasRef.current, track, lines, shape, art ? look : 'colour', art);
  }, [art, track, lines, shape, look]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toBlob = () =>
    new Promise<Blob | null>((resolve) => {
      try {
        canvasRef.current?.toBlob((b) => resolve(b), 'image/png');
      } catch {
        resolve(null);
      }
    });

  const save = async () => {
    const blob = await toBlob();
    if (!blob) return setStatus("Couldn't create the image.");
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${`${track.artist} - ${track.title}`.replace(/[\\/:*?"<>|]+/g, '_')} lyrics.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    setStatus('Saved.');
  };

  const copy = async () => {
    const blob = await toBlob();
    if (!blob) return setStatus("Couldn't create the image.");
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      setStatus('Copied. Paste it anywhere.');
    } catch {
      setStatus("Copying images isn't allowed here. Use Save instead.");
    }
  };

  const chip = (on: boolean): React.CSSProperties => ({
    padding: '7px 14px',
    borderRadius: on ? '10px' : '9999px',
    border: '1px solid var(--md-sys-color-outline-variant)',
    background: on ? 'var(--md-sys-color-secondary-container)' : 'transparent',
    color: on ? 'var(--md-sys-color-on-secondary-container)' : 'var(--md-sys-color-on-surface)',
    fontSize: '12.5px',
    fontWeight: 700,
    cursor: 'pointer',
    transition: 'border-radius 260ms var(--m3-spring-spatial-fast)'
  });

  const [W, H] = SIZES[shape];

  return createPortal(
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10000,
        background: 'rgba(0,0,0,0.6)',
        backdropFilter: 'blur(14px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px'
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Lyric card"
        onClick={(e) => e.stopPropagation()}
        style={{
          display: 'flex',
          gap: '24px',
          alignItems: 'stretch',
          maxHeight: '90vh',
          padding: '24px',
          borderRadius: '32px',
          background: 'var(--md-sys-color-surface-container-high)',
          color: 'var(--md-sys-color-on-surface)',
          boxShadow: '0 24px 64px rgba(0,0,0,0.5)',
          animation: 'm3ModalSpringIn 412ms var(--m3-spring-spatial-default) both'
        }}
      >
        <canvas
          ref={canvasRef}
          style={{
            height: 'min(72vh, 640px)',
            aspectRatio: `${W} / ${H}`,
            maxWidth: '50vw',
            borderRadius: '20px',
            background: 'var(--md-sys-color-surface-container)',
            boxShadow: '0 12px 32px rgba(0,0,0,0.35)'
          }}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px', width: '240px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '22px', fontWeight: 800 }}>Lyric card</h2>
            <p style={{ margin: '4px 0 0', fontSize: '13px', color: 'var(--md-sys-color-on-surface-variant)' }}>
              {lines.length} {lines.length === 1 ? 'line' : 'lines'} from {track.title}
            </p>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <span style={{ fontSize: '12px', fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--md-sys-color-primary)' }}>Size</span>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              {(['portrait', 'square', 'story'] as Shape[]).map((s) => (
                <button key={s} type="button" style={chip(shape === s)} onClick={() => setShape(s)} aria-pressed={shape === s}>
                  {s === 'portrait' ? 'Portrait' : s === 'square' ? 'Square' : 'Story'}
                </button>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <span style={{ fontSize: '12px', fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--md-sys-color-primary)' }}>Background</span>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button
                type="button"
                style={{ ...chip(look === 'artwork' && !!art), opacity: art ? 1 : 0.4 }}
                onClick={() => setLook('artwork')}
                disabled={!art}
                title={art ? undefined : "The artwork couldn't be loaded for the card"}
                aria-pressed={look === 'artwork' && !!art}
              >
                Artwork
              </button>
              <button type="button" style={chip(look === 'colour' || !art)} onClick={() => setLook('colour')} aria-pressed={look === 'colour' || !art}>
                Theme colour
              </button>
            </div>
          </div>
          <div style={{ flex: 1 }} />
          {status && (
            <div role="status" style={{ fontSize: '13px', color: 'var(--md-sys-color-on-surface-variant)' }}>
              {status}
            </div>
          )}
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              onClick={copy}
              style={{ flex: 1, height: '44px', borderRadius: '22px', border: '1px solid var(--md-sys-color-outline-variant)', background: 'transparent', color: 'var(--md-sys-color-primary)', fontWeight: 800, fontSize: '14px', cursor: 'pointer' }}
            >
              Copy
            </button>
            <button
              type="button"
              onClick={save}
              style={{ flex: 1, height: '44px', borderRadius: '22px', border: 0, background: 'var(--md-sys-color-primary)', color: 'var(--md-sys-color-on-primary)', fontWeight: 800, fontSize: '14px', cursor: 'pointer' }}
            >
              Save
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ height: '36px', border: 0, background: 'transparent', color: 'var(--md-sys-color-on-surface-variant)', fontWeight: 700, cursor: 'pointer' }}
          >
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
