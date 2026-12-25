import { useCallback, useEffect, useState } from 'react';
import { ipcClient } from '../services/ipcClient';
import {
  DEFAULT_LIVE_SETTINGS,
  DEFAULT_LIVE_STATE,
  type LiveMode,
  type LiveSettings,
  type LiveState,
  type LiveStateResult
} from '../types/live';

function normalizeState(value: LiveState | undefined): LiveState {
  return {
    mode: value?.mode === 'portrait' ? 'portrait' : 'desktop',
    settings: { ...DEFAULT_LIVE_SETTINGS, ...value?.settings },
    outputOpen: Boolean(value?.outputOpen),
    browserOutputOpen: Boolean(value?.browserOutputOpen),
    browserOutputUrl: typeof value?.browserOutputUrl === 'string' && value.browserOutputUrl ? value.browserOutputUrl : null
  };
}

export interface UseLiveModeResult {
  state: LiveState;
  available: boolean;
  error: string;
  setMode: (mode: LiveMode) => Promise<void>;
  setSettings: (settings: Partial<LiveSettings>) => Promise<void>;
  setOutputOpen: (open: boolean) => Promise<void>;
  setBrowserOutputOpen: (open: boolean) => Promise<void>;
}

/** Live state is owned/persisted by the main process; this hook only mirrors it. */
export function useLiveMode(): UseLiveModeResult {
  const [state, setState] = useState<LiveState>(DEFAULT_LIVE_STATE);
  const [available, setAvailable] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!ipcClient.isAvailable()) return undefined;
    let alive = true;
    const update = (value: LiveState): void => {
      if (alive) {
        setAvailable(true);
        setState(normalizeState(value));
      }
    };
    const unsubscribe = ipcClient.onLiveState(update);
    void ipcClient.getLiveState().then(result => {
      if (alive && result?.success && result.state) update(result.state);
    }).catch(() => {
      // Browser/legacy fallback: do not surface IPC errors in the learning UI.
    });
    return () => {
      alive = false;
      unsubscribe?.();
    };
  }, []);

  const runCommand = useCallback(async (command: () => Promise<LiveStateResult>): Promise<void> => {
    if (!ipcClient.isAvailable()) return;
    setError('');
    try {
      const result = await command();
      if (result.state) setState(normalizeState(result.state));
      if (!result.success) setError(result.error || '直播设置更新失败');
    } catch {
      setError('直播设置更新失败');
    }
  }, []);

  const setMode = useCallback((mode: LiveMode) => runCommand(() => ipcClient.setLiveMode(mode)), [runCommand]);
  const setSettings = useCallback((settings: Partial<LiveSettings>) => runCommand(() => ipcClient.setLiveSettings(settings)), [runCommand]);
  const setOutputOpen = useCallback((open: boolean) => runCommand(() => ipcClient.setLiveOutputOpen(open)), [runCommand]);
  const setBrowserOutputOpen = useCallback((open: boolean) => runCommand(() => ipcClient.setLiveBrowserOutputOpen(open)), [runCommand]);

  return { state, available, error, setMode, setSettings, setOutputOpen, setBrowserOutputOpen };
}

export default useLiveMode;
