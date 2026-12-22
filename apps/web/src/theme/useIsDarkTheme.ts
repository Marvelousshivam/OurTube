/**
 * True while the app shows its dark scheme (dark or AMOLED mode, or System
 * mode with the OS set to dark). Re-renders when either changes.
 */
import { useEffect, useState } from 'react';
import { useSettingsStore } from '../store/settingsStore';
import { isDarkMode } from './themeEngine';

export function useIsDarkTheme(): boolean {
  const mode = useSettingsStore((s) => s.themeMode);
  const [systemDark, setSystemDark] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
  );
  useEffect(() => {
    if (mode !== 'system' || typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [mode]);
  return mode === 'system' ? systemDark : isDarkMode(mode);
}
