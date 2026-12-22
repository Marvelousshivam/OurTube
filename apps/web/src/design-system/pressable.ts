/**
 * Keyboard and screen-reader support for a clickable element that isn't a
 * <button>. Spread next to its onClick: it can be reached with Tab and pressed
 * with Enter or Space.
 *
 *   <div {...PRESSABLE} onClick={open}>
 *
 * PRESSABLE_ROW is for rows and cards with buttons of their own inside: a
 * "button" role would hide those from screen readers.
 */
import type React from 'react';

function onKeyDown(e: React.KeyboardEvent): void {
  if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
  e.preventDefault();
  e.stopPropagation(); // Space is also play/pause
  e.currentTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
}

export const PRESSABLE = { role: 'button', tabIndex: 0, onKeyDown } as const;
export const PRESSABLE_ROW = { role: 'group', tabIndex: 0, onKeyDown } as const;
