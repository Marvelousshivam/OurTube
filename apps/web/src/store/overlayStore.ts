/** Full-screen extras any part of the app can open. */
import { create } from 'zustand';
import { openTab } from '../navigation/router';

interface OverlayState {
  open: 'year' | 'import' | 'report' | null;
  /** A Library tab to show next, taken by the Library page. */
  libraryTab: string | null;
}

export const useOverlays = create<OverlayState>(() => ({ open: null, libraryTab: null }));

export const openOverlay = (open: OverlayState['open']) => useOverlays.setState({ open });

export function openLibraryTab(tab: string): void {
  useOverlays.setState({ libraryTab: tab });
  openTab('library');
}
