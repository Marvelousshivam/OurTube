/**
 * What went wrong lately, for "Report a problem".
 *
 * Warnings, errors and a few playback events. On the desktop they also go to a
 * log file on this PC (src-tauri logfile.rs), so a crash can be reported after
 * a restart. Lines are cleaned of anything personal before they are kept.
 */
import { invoke } from '@tauri-apps/api/core';
import { isDesktopApp } from '../api/desktop';

const KEEP = 400;
const MAX_LINE = 700;
const FLUSH_MS = 2000;

const lines: string[] = [];
let unsent: string[] = [];
let lastText = '';
let repeats = 0;
let timer: number | undefined;

/** Takes out addresses, sign-in data, e-mails and names. */
export function redact(input: string): string {
  let s = input
    // Web addresses keep their host only: the rest can hold keys and song ids.
    .replace(/\b(https?|wss?):\/\/([^\s/?#"'<>()]+)[^\s"'<>)]*/gi, (_m, scheme, host) => `${scheme}://${host.replace(/^.*@/, '')}/…`)
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\s"']+/gi, '$1[user]')
    .replace(/(\/(?:home|Users)\/)[^/\s"']+/g, '$1[user]')
    .replace(/\b(cookie|authorization|token|secret|password|session(?:key|_key)?|api_?(?:key|sig|secret)|sapisid\w*|sig(?:nature)?)(["']?\s*[:=]\s*["']?)[^\s"',;&}]+/gi, '$1$2[removed]')
    .replace(/[A-Za-z0-9_+=-]{32,}/g, '[removed]');
  for (const name of accountNames()) s = s.split(name).join('[account]');
  return s;
}

function accountNames(): string[] {
  try {
    const auth = JSON.parse(localStorage.getItem('ourtube_auth_cache') || '{}');
    return (auth.accounts ?? [])
      .flatMap((a: any) => [a.name, a.email, ...(a.channels ?? []).flatMap((c: any) => [c.name, c.handle])])
      .filter((n: unknown): n is string => typeof n === 'string' && n.length > 3)
      .sort((a: string, b: string) => b.length - a.length);
  } catch {
    return [];
  }
}

function describe(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}${value.stack ? ` @ ${value.stack.split('\n').slice(1, 4).join(' ').replace(/\s+/g, ' ')}` : ''}`;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function add(line: string): void {
  lines.push(line);
  if (lines.length > KEEP) lines.shift();
  if (!isDesktopApp()) return;
  unsent.push(line);
  if (unsent.length > 200) unsent.shift();
  timer ??= window.setTimeout(flush, FLUSH_MS);
}

async function flush(): Promise<void> {
  window.clearTimeout(timer);
  timer = undefined;
  const batch = unsent;
  unsent = [];
  if (batch.length) await invoke('log_write', { lines: batch }).catch(() => {});
}

const stamp = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

export function note(level: 'info' | 'warn' | 'error', ...parts: unknown[]): void {
  try {
    // Cut before cleaning, so a huge object costs little.
    const text = redact(parts.map((p) => describe(p).slice(0, 4000)).join(' ').replace(/\s+/g, ' ')).slice(0, MAX_LINE);
    if (text === lastText) {
      repeats++;
      return;
    }
    if (repeats) add(`${stamp()} info  (the line above ${repeats} more times)`);
    repeats = 0;
    lastText = text;
    add(`${stamp()} ${level.padEnd(5)} ${text}`);
  } catch {
    /* logging must never cause a problem itself */
  }
}

/** The log so far, oldest first. On the desktop it includes earlier runs. */
export async function readLog(): Promise<string> {
  if (isDesktopApp()) {
    await flush();
    const saved = await invoke<string>('log_read').catch(() => '');
    // Lines from the Rust side weren't cleaned yet.
    if (saved) return saved.split('\n').slice(-KEEP).map(redact).join('\n').trim();
  }
  return lines.join('\n');
}

let started = false;

export function startLog(): void {
  if (started) return;
  started = true;
  for (const level of ['warn', 'error'] as const) {
    const usual = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      usual(...args);
      note(level, ...args);
    };
  }
  window.addEventListener('error', (e) => {
    if (e.error || e.message) note('error', 'Uncaught', e.error ?? e.message);
  });
  window.addEventListener('unhandledrejection', (e) => note('error', 'Unhandled', e.reason));
  window.addEventListener('pagehide', () => void flush());
}
