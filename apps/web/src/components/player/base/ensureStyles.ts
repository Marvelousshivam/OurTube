/** Adds a stylesheet to the document once, by id (shared by the player parts). */
const added = new Set<string>();

export function ensureStyles(id: string, css: string): void {
  if (added.has(id) || typeof document === 'undefined') return;
  added.add(id);
  const el = document.createElement('style');
  el.dataset.otStyles = id;
  el.textContent = css;
  document.head.appendChild(el);
}
