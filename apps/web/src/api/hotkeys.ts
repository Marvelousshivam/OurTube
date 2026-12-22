/**
 * Global hotkeys (desktop): the actions, their default keys, and turning a
 * key press into the form the Rust side registers ("Ctrl+Alt+KeyP").
 */
import { invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';
import { useSettingsStore } from '../store/settingsStore';
import { isDesktopApp } from './desktop';

export type HotkeyAction =
  | 'toggle'
  | 'next'
  | 'previous'
  | 'volumeUp'
  | 'volumeDown'
  | 'seekBack'
  | 'seekForward'
  | 'like'
  | 'mini'
  | 'show';

export const HOTKEY_ACTIONS: { action: HotkeyAction; label: string; keys: string }[] = [
  { action: 'toggle', label: 'Play or pause', keys: 'Ctrl+Alt+Space' },
  { action: 'next', label: 'Next song', keys: 'Ctrl+Alt+ArrowRight' },
  { action: 'previous', label: 'Previous song', keys: 'Ctrl+Alt+ArrowLeft' },
  { action: 'volumeUp', label: 'Volume up', keys: 'Ctrl+Alt+ArrowUp' },
  { action: 'volumeDown', label: 'Volume down', keys: 'Ctrl+Alt+ArrowDown' },
  { action: 'seekBack', label: 'Back 10 seconds', keys: '' },
  { action: 'seekForward', label: 'Forward 10 seconds', keys: '' },
  { action: 'like', label: 'Like the song', keys: 'Ctrl+Alt+KeyL' },
  { action: 'mini', label: 'Mini player', keys: 'Ctrl+Alt+KeyM' },
  { action: 'show', label: 'Open OurTube', keys: 'Ctrl+Alt+KeyO' }
];

export type HotkeyMap = Partial<Record<HotkeyAction, string>>;

/** The user's keys, falling back to the defaults ('' = no shortcut). */
export function effectiveKeys(custom: HotkeyMap): Record<HotkeyAction, string> {
  return Object.fromEntries(HOTKEY_ACTIONS.map((a) => [a.action, custom[a.action] ?? a.keys])) as Record<HotkeyAction, string>;
}

const MODIFIER_CODES = /^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/;
/** Physical keys Windows lets an app register. */
const USABLE =
  /^(Key[A-Z]|Digit\d|Numpad(\d|Add|Subtract|Multiply|Divide|Decimal|Enter)|F([1-9]|1\d|2[0-4])|Arrow(Up|Down|Left|Right)|Space|Enter|Backspace|Insert|Delete|Home|End|PageUp|PageDown|Comma|Period|Slash|Semicolon|Quote|BracketLeft|BracketRight|Backslash|Backquote|Minus|Equal)$/;

export type Captured = { keys: string } | { waiting: true } | { problem: string };

export function captureKeys(e: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>): Captured {
  if (!e.code || MODIFIER_CODES.test(e.code)) return { waiting: true };
  if (!USABLE.test(e.code)) return { problem: 'That key can’t be used' };
  // Shift alone would block typing capitals in every other app.
  if (!e.ctrlKey && !e.altKey && !e.metaKey) return { problem: 'Add Ctrl, Alt or Win' };
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean);
  return { keys: [...mods, e.code].join('+') };
}

const NAMES: Record<string, string> = {
  Super: 'Win', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Comma: ',', Period: '.', Slash: '/',
  Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Backquote: '`', Minus: '-', Equal: '=',
  PageUp: 'Page Up', PageDown: 'Page Down', NumpadAdd: 'Num +', NumpadSubtract: 'Num -', NumpadMultiply: 'Num *',
  NumpadDivide: 'Num /', NumpadDecimal: 'Num .', NumpadEnter: 'Num Enter'
};
export function keyParts(keys: string): string[] {
  return keys
    ? keys.split('+').map((k) => NAMES[k] ?? k.replace(/^Key|^Digit/, '').replace(/^Numpad/, 'Num '))
    : [];
}

/** Why a shortcut isn't active, from the last registration. */
export const useHotkeyErrors = create<{ errors: Partial<Record<string, string>> }>(() => ({ errors: {} }));

let paused = false;
let queue: Promise<void> = Promise.resolve();

function push(): void {
  const { hotkeysEnabled, hotkeys } = useSettingsStore.getState();
  const bindings =
    hotkeysEnabled && !paused
      ? Object.entries(effectiveKeys(hotkeys))
          .filter(([, keys]) => keys)
          .map(([action, keys]) => ({ action, keys }))
      : [];
  // One at a time, so a quick on/off can't finish in the wrong order.
  queue = queue
    .then(() => invoke<{ action: string; message: string }[] | null>('hotkeys_set', { bindings }))
    .then((failed) => {
      if (!paused) useHotkeyErrors.setState({ errors: Object.fromEntries((failed ?? []).map((f) => [f.action, f.message])) });
    })
    .catch((err) => console.warn('[OurTube] Hotkeys not set:', err));
}

/** While a new shortcut is being pressed, the old ones must not fire. */
export function pauseHotkeys(on: boolean): void {
  if (paused === on || !isDesktopApp()) return;
  paused = on;
  push();
}

export function startHotkeys(): () => void {
  push();
  return useSettingsStore.subscribe((s, prev) => {
    if (s.hotkeysEnabled !== prev.hotkeysEnabled || s.hotkeys !== prev.hotkeys) push();
  });
}
