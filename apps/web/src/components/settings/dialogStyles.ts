/** Shared look of the backup and report dialogs. */
export const DIALOG_CSS = `
.otd-scrim { position: fixed; inset: 0; z-index: 10000; background: rgba(0,0,0,0.5); display: flex; align-items: center; justify-content: center; padding: calc(24px + var(--titlebar-h, 0px)) 24px 24px; animation: m3BackdropFade 200ms ease both; }
.otd { width: min(640px, 100%); max-height: 100%; overflow-y: auto; display: flex; flex-direction: column; gap: 16px; padding: 26px; box-sizing: border-box; border-radius: 28px; background: var(--md-sys-color-surface-container); color: var(--md-sys-color-on-surface); box-shadow: 0 24px 60px rgba(0,0,0,0.4); scrollbar-width: thin; }
.otd:focus-visible { outline: none !important; }
.otd h2 { margin: 0; font-size: 22px; font-weight: 800; }
.otd p { margin: 0; font-size: 14px; line-height: 1.55; color: var(--md-sys-color-on-surface-variant); }
.otd p[role='alert'] { color: var(--md-sys-color-error); }
.otd label { font-size: 13.5px; font-weight: 700; display: flex; flex-direction: column; gap: 8px; }
.otd :is(textarea, select, pre) { font: 500 14px/1.5 var(--font-body, inherit); color: var(--md-sys-color-on-surface); background: var(--md-sys-color-surface-container-highest); border: 1px solid var(--md-sys-color-outline-variant); border-radius: 14px; padding: 12px 14px; box-sizing: border-box; width: 100%; margin: 0; }
.otd textarea { min-height: 96px; resize: vertical; }
.otd pre { font: 12px/1.55 ui-monospace, Consolas, monospace; height: 230px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.otd :is(textarea, select, pre):focus-visible { outline: 2px solid var(--md-sys-color-primary); outline-offset: -1px; }
.otd-foot { display: flex; gap: 10px; justify-content: flex-end; align-items: center; flex-wrap: wrap; }
.otd-b { height: 42px; padding: 0 20px; border: 0; border-radius: 21px; font: 700 14px/1 var(--font-body, inherit); cursor: pointer; background: transparent; color: var(--md-sys-color-primary); }
.otd-b[data-k='main'] { background: var(--md-sys-color-primary); color: var(--md-sys-color-on-primary); }
.otd-b[data-k='tonal'] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); }
.otd-b:disabled { opacity: 0.45; cursor: default; }
.otd-acc { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 0.9fr); gap: 14px; align-items: center; padding: 12px 14px; border-radius: 16px; background: var(--md-sys-color-surface-container-high); }
.otd-acc strong, .otd-acc small { display: block; overflow-wrap: anywhere; }
.otd-acc small { margin-top: 2px; font-size: 12.5px; color: var(--md-sys-color-on-surface-variant); }
.otd label.otd-check { flex-direction: row; align-items: center; gap: 12px; font-weight: 600; cursor: pointer; }
.otd-check input { width: 18px; height: 18px; margin: 0; accent-color: var(--md-sys-color-primary); }
`;
