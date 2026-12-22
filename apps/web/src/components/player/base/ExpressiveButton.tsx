/**
 * M3 Expressive icon button: round at rest, squarer when selected, and it
 * squishes into a tighter shape while pressed. All shape changes run on the
 * theme's spatial springs, so the motion personality applies.
 */
import React from 'react';
import { ensureStyles } from './ensureStyles';

const CSS = `
.otx-btn {
  --otx-size: 56px;
  --otx-width: var(--otx-size);
  width: var(--otx-width);
  height: var(--otx-size);
  flex: 0 0 auto;
  border: 0;
  padding: 0;
  margin: 0;
  border-radius: calc(var(--otx-size) / 2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  background: var(--otx-bg);
  color: var(--otx-fg);
  font: inherit;
  font-weight: 700;
  position: relative;
  isolation: isolate;
  transition:
    border-radius 348ms var(--m3-spring-spatial-fast),
    transform 348ms var(--m3-spring-spatial-fast),
    width 412ms var(--m3-spring-spatial-default),
    background-color 212ms var(--m3-spring-effects-default),
    color 212ms var(--m3-spring-effects-default);
}
.otx-btn::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: currentColor;
  opacity: 0;
  transition: opacity 137ms var(--m3-spring-effects-fast);
  pointer-events: none;
}
.otx-btn:hover::after { opacity: 0.08; }
.otx-btn:focus-visible { outline: 3px solid var(--md-sys-color-primary); outline-offset: 3px; }
.otx-btn:active::after { opacity: 0.12; }
.otx-btn[data-selected='true'] { border-radius: calc(var(--otx-size) * 0.3); }
.otx-btn:active { transform: scale(0.9); border-radius: calc(var(--otx-size) * 0.22); }
.otx-btn:disabled { opacity: 0.4; cursor: default; }
.otx-btn[data-variant='filled'] { --otx-bg: var(--md-sys-color-primary); --otx-fg: var(--md-sys-color-on-primary); }
.otx-btn[data-variant='tonal'] { --otx-bg: var(--md-sys-color-secondary-container); --otx-fg: var(--md-sys-color-on-secondary-container); }
.otx-btn[data-variant='surface'] { --otx-bg: var(--md-sys-color-surface-container-highest); --otx-fg: var(--md-sys-color-on-surface); }
.otx-btn[data-variant='text'] { --otx-bg: transparent; --otx-fg: var(--md-sys-color-on-surface-variant); }
.otx-btn[data-variant='text'][data-selected='true'] { --otx-bg: var(--md-sys-color-primary-container); --otx-fg: var(--md-sys-color-on-primary-container); }
.otx-btn .material-symbols-rounded {
  font-size: calc(var(--otx-size) * 0.46);
  transition: transform 348ms var(--m3-spring-spatial-fast);
}
.otx-btn[data-selected='true'] .material-symbols-rounded {
  font-variation-settings: 'FILL' 1, 'wght' var(--icon-wght, 400), 'GRAD' 0, 'opsz' 24;
}
`;

export interface ExpressiveButtonProps {
  icon: string;
  label: string;
  onClick: () => void;
  size?: number;
  /** Width when wider than tall (the play button stretches while playing). */
  width?: number;
  variant?: 'filled' | 'tonal' | 'surface' | 'text';
  selected?: boolean;
  disabled?: boolean;
  /** Text shown after the icon. */
  text?: string;
  iconSize?: number;
}

export const ExpressiveButton: React.FC<ExpressiveButtonProps> = ({
  icon,
  label,
  onClick,
  size = 48,
  width,
  variant = 'text',
  selected = false,
  disabled,
  text,
  iconSize
}) => {
  ensureStyles('otx-button', CSS);
  return (
    <button
      type="button"
      className="otx-btn"
      data-variant={variant}
      data-selected={selected}
      aria-label={label}
      aria-pressed={variant === 'text' ? selected : undefined}
      title={label}
      disabled={disabled}
      onClick={onClick}
      style={
        {
          '--otx-size': `${size}px`,
          '--otx-width': `${width ?? size}px`,
          padding: text ? '0 18px 0 14px' : undefined
        } as React.CSSProperties
      }
    >
      <span className="material-symbols-rounded" aria-hidden="true" style={iconSize ? { fontSize: `${iconSize}px` } : undefined}>
        {icon}
      </span>
      {text && <span style={{ fontSize: '14px' }}>{text}</span>}
    </button>
  );
};
