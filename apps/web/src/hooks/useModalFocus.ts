/**
 * Keyboard handling for a dialog: focus moves in when it opens, Tab stays
 * inside it, and focus goes back to where it was when it closes.
 */
import { useEffect, useRef } from 'react';

const FOCUSABLE =
  'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function useModalFocus<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const before = document.activeElement as HTMLElement | null;
    if (!box.contains(before)) {
      box.tabIndex = -1;
      box.style.outline = 'none';
      box.focus({ preventScroll: true });
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (!items.length) return e.preventDefault();
      const at = document.activeElement;
      const [first, last] = [items[0], items[items.length - 1]];
      if (e.shiftKey ? at === first || at === box : at === last) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    box.addEventListener('keydown', onKey);
    return () => {
      box.removeEventListener('keydown', onKey);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  return ref;
}
