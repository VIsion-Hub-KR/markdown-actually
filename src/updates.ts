import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useCallback, useEffect, useState } from 'react';
import { version as currentVersion } from '../src-tauri/tauri.conf.json';
import releaseNotes from './releaseNotes.json';
import { isNative } from './native';
import { isWindows } from './platform';

// Native code (update.rs) looks for a new version and downloads it; every window shows the same state.
export interface UpdateState {
  phase: 'none' | 'available' | 'downloading' | 'installing' | 'ready' | 'failed' | 'installed';
  version: string;
  notes?: string | null;
  percent: number | null;
  message: string | null;
}

const RELEASES = 'https://github.com/VIsion-Hub-KR/markdown-actually/releases/tag/';
export const releaseUrl = (version: string) => `${RELEASES}v${version}${isWindows() ? '-windows' : ''}`;

const LAST_VERSION = 'markdown:last-version';

// Read before App saves its preferences. Older builds stored the theme on every launch.
export function installedUpdate(): UpdateState | null {
  try {
    const previous = localStorage.getItem(LAST_VERSION);
    if (previous === null ? localStorage.getItem('markdown:theme') === null
      : previous.localeCompare(currentVersion, 'en', { numeric: true }) >= 0) return null;
    const changes: Record<string, string[]> = releaseNotes;
    return { phase: 'installed', version: currentVersion, notes: changes[currentVersion]?.join('\n'), percent: null, message: null };
  } catch { return null; }
}

export function useUpdate(label: string): { update: UpdateState | null; download: () => void; restart: () => void } {
  const [installed] = useState(() => label === 'main' && isNative() ? installedUpdate() : null);
  useEffect(() => {
    if (label !== 'main' || !isNative()) return;
    try { localStorage.setItem(LAST_VERSION, currentVersion); } catch { /* Optional storage. */ }
  }, [label]);
  const [update, setUpdate] = useState<UpdateState | null>(null);
  useEffect(() => {
    if (!isNative()) return;
    let disposed = false, heard = false, stop: (() => void) | undefined;
    void (async () => {
      const unlisten = await listen<UpdateState>('update-state', event => { heard = true; if (!disposed) setUpdate(event.payload); });
      if (disposed) { unlisten(); return; }
      stop = unlisten;
      const now = await invoke<UpdateState>('update_state');
      if (!disposed && !heard) setUpdate(now); // an event that came first is newer
    })().catch(() => {}); // The app works the same without update news.
    return () => { disposed = true; stop?.(); };
  }, []);
  const download = useCallback(() => { void invoke('download_update').catch(() => {}); }, []);
  const restart = useCallback(() => { void invoke('restart_to_update').catch(() => {}); }, []);
  return { update: update && update.phase !== 'none' ? update : installed, download, restart };
}
