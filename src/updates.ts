import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useCallback, useEffect, useState } from 'react';
import { isNative } from './native';
import { isWindows } from './platform';

// Native code (update.rs) looks for a new version and downloads it; every window shows the same state.
export interface UpdateState {
  phase: 'none' | 'available' | 'downloading' | 'installing' | 'ready' | 'failed';
  version: string;
  percent: number | null;
  message: string | null;
}

const RELEASES = 'https://github.com/VIsion-Hub-KR/markdown-actually/releases/tag/';
export const releaseUrl = (version: string) => `${RELEASES}v${version}${isWindows() ? '-windows' : ''}`;

export function useUpdate(): { update: UpdateState | null; download: () => void; restart: () => void } {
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
  return { update, download, restart };
}
