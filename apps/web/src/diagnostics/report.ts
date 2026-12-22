/** Builds a problem report. Nothing is sent: the user saves, copies or posts it. */
import { invoke } from '@tauri-apps/api/core';
import { bridgeClient } from '../api/bridgeClient';
import { isDesktopApp } from '../api/desktop';
import { currentEqProfile, useSettingsStore } from '../store/settingsStore';
import { usePlayerStore } from '../store/playerStore';
import { note, readLog, redact } from './log';

export const ISSUES_URL = 'https://github.com/Marvelousshivam/OurTube/issues/new';
/** Longer addresses are cut off or refused. */
const MAX_URL = 6000;

const yes = (v: boolean) => (v ? 'on' : 'off');

/** What the app was running on and how it was set up. No names or song titles. */
export async function describeSetup(): Promise<string> {
  const s = useSettingsStore.getState();
  const p = usePlayerStore.getState();
  const rows: [string, string][] = [];
  if (isDesktopApp()) {
    const sys = await invoke<Record<string, string>>('system_info').catch(() => null);
    rows.push(['App', `OurTube desktop ${sys?.version ?? '?'}`], ['System', sys ? `${sys.os}, ${sys.arch}, WebView2 ${sys.webview}` : 'unknown']);
    const dac = await invoke<Record<string, any>>('dac_state').catch(() => null);
    if (dac?.sampleRate) {
      rows.push(['Sound engine', `${dac.mode}, ${dac.bitDepth}-bit ${dac.sampleRate} Hz on ${redact(String(dac.deviceName))}${dac.error ? `, error: ${redact(String(dac.error))}` : ''}`]);
    }
  } else {
    rows.push(['App', 'OurTube web'], ['Browser', navigator.userAgent]);
  }
  rows.push(
    ['Window', `${window.innerWidth}×${window.innerHeight} at ${Math.round(window.devicePixelRatio * 100)}%`],
    ['Signed in', bridgeClient.getAuthState().isAuthenticated ? 'yes' : 'no'],
    ['Look', `${s.themeMode} mode, ${s.themeBundle.name} theme, ${s.playerStyle.toLowerCase()} player, reduced motion ${yes(s.reduceMotion)}`],
    ['Playback', `${p.playbackMode}, ${p.isPlaying ? 'playing' : 'not playing'}, ${p.activeStreamSpec?.badgeText ?? 'no stream'}, speed ${p.playbackSpeed}×`],
    [
      'Sound settings',
      `bit-perfect ${yes(s.dacBitPerfectExclusive)}, own output device ${yes(s.outputDeviceId !== null)}, gapless ${yes(s.gapless)}, crossfade ${yes(s.crossfadeEnabled)}, equalizer ${yes(currentEqProfile().enabled)}, normalization ${yes(s.audioNormalization)}, quality ${s.audioQuality}, ${s.losslessAddons.filter((a) => a.enabled).length} lossless addon(s)`
    ]
  );
  return rows.map(([k, v]) => `${k}: ${v}`).join('\n');
}

export async function buildReport(what: string): Promise<string> {
  // A setup that can't be read (the app is broken, after all) still leaves the log.
  const setup = await describeSetup().catch((e) => `Setup unknown: ${String(e)}`);
  const log = (await readLog()) || '(nothing logged)';
  return `OurTube problem report, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC

What happened
${what.trim() || '(not described)'}

Setup
${setup}

Log (times in UTC)
${log}
`;
}

/** Address of a new GitHub issue with the description and setup filled in. */
export async function issueUrl(what: string): Promise<string> {
  const setup = await describeSetup().catch(() => '');
  const title = what.trim().split('\n')[0].slice(0, 90) || 'Problem report';
  const make = (text: string) =>
    `${ISSUES_URL}?${new URLSearchParams({
      title,
      body: `${text.trim()}\n\n**Setup**\n\`\`\`\n${setup}\n\`\`\`\n\n**Log**\n\n<!-- Your report is copied: paste it here with Ctrl+V -->\n`
    })}`;
  let text = what;
  while (make(text).length > MAX_URL && text.length) text = text.slice(0, Math.floor(text.length * 0.8) - 1);
  return make(text);
}

/** Opens a web page in the user's own browser. */
export function openInBrowser(url: string): void {
  if (isDesktopApp()) invoke('plugin:opener|open_url', { url }).catch(() => window.open(url, '_blank'));
  else window.open(url, '_blank', 'noopener');
}

/** Logs how songs are being played. */
export function logPlayback(): void {
  usePlayerStore.subscribe((s, prev) => {
    const spec = s.activeStreamSpec;
    if (spec && (spec.badgeText !== prev.activeStreamSpec?.badgeText || spec.outputMode !== prev.activeStreamSpec?.outputMode)) {
      note('info', `Playing ${spec.badgeText}${spec.outputMode ? ` through ${spec.outputMode}` : ''}`);
    }
    if (s.playbackNotice && s.playbackNotice !== prev.playbackNotice) note('warn', 'Shown to the user:', s.playbackNotice);
  });
}
