import { useCallback, useEffect, useRef, useState } from 'react';
import { useVideo } from '../contexts/AppContext';
import { ipcClient } from '../services/ipcClient';

export type TranscribePhase =
  | 'idle'
  | 'probe'
  | 'extract'
  | 'transcribe'
  | 'merge'
  | 'done'
  | 'error'
  | 'canceled';

export interface AsrProgressPayload {
  requestId: string;
  phase: 'probe' | 'extract' | 'transcribe' | 'merge' | 'done' | 'error' | 'canceled';
  chunkIndex?: number;
  totalChunks?: number;
  percent?: number;
  message?: string;
}

export interface TranscribeVideoResult {
  success: boolean;
  cues?: Array<{ start: number; end: number; text: string }>;
  text?: string;
  cached?: boolean;
  model?: string;
  chunks?: number;
  canceled?: boolean;
  error?: string;
}

export interface TranscribeResultSummary {
  cueCount: number;
  cached: boolean;
  text?: string;
  model?: string;
  chunks?: number;
}

export interface UseTranscribeResult {
  transcribing: boolean;
  phase: TranscribePhase;
  percent: number;
  message: string;
  error: string | null;
  lastResult: TranscribeResultSummary | null;
  startTranscribe: () => Promise<void>;
  cancelTranscribe: () => Promise<void>;
}

interface TranscribeIpcClient {
  isAvailable: () => boolean;
  transcribeVideo: (options: {
    videoPath: string;
    requestId?: string;
    model?: string;
    language?: string;
  }) => Promise<TranscribeVideoResult>;
  abortTranscribe: (requestId: string) => Promise<{ success: boolean; error?: string }>;
  onAsrProgress: (listener: (payload: AsrProgressPayload) => void) => () => void;
}

/**
 * 主进程的转写 API 由独立模块实现；这里做一次运行时形状检查，
 * 避免类型尚未同步（或旧版本 preload）时直接抛 TypeError。
 */
const getTranscribeClient = (): TranscribeIpcClient | null => {
  const candidate = ipcClient as unknown as Partial<TranscribeIpcClient>;
  if (
    typeof candidate.transcribeVideo !== 'function' ||
    typeof candidate.onAsrProgress !== 'function'
  ) {
    return null;
  }
  return candidate as TranscribeIpcClient;
};

const clampPercent = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
};

const createRequestId = (): string =>
  `asr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

export const useTranscribe = (): UseTranscribeResult => {
  const { videoPath } = useVideo();

  const [transcribing, setTranscribing] = useState<boolean>(false);
  const [phase, setPhase] = useState<TranscribePhase>('idle');
  const [percent, setPercent] = useState<number>(0);
  const [message, setMessage] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<TranscribeResultSummary | null>(null);

  const mountedRef = useRef<boolean>(true);
  const transcribingRef = useRef<boolean>(false);
  const activeRequestRef = useRef<string | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  const clearSubscription = useCallback((): void => {
    if (unsubscribeRef.current) {
      try {
        unsubscribeRef.current();
      } catch (e) {
        console.error('取消 ASR 进度订阅失败:', e);
      }
      unsubscribeRef.current = null;
    }
  }, []);

  // 组件卸载时取消订阅并中止进行中的转写
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearSubscription();
      const requestId = activeRequestRef.current;
      activeRequestRef.current = null;
      transcribingRef.current = false;
      if (requestId) {
        const client = getTranscribeClient();
        if (client && typeof client.abortTranscribe === 'function') {
          void Promise.resolve(client.abortTranscribe(requestId)).catch(e => {
            console.error('卸载时中止转写失败:', e);
          });
        }
      }
    };
  }, [clearSubscription]);

  const startTranscribe = useCallback(async (): Promise<void> => {
    // 防重复点击：进行中直接忽略
    if (transcribingRef.current) return;

    if (!videoPath) {
      setError('请先打开视频');
      setPhase('error');
      return;
    }

    const client = getTranscribeClient();
    const available = typeof ipcClient.isAvailable === 'function' ? ipcClient.isAvailable() : false;
    if (!available || !client) {
      setError('Electron API不可用，无法转写字幕');
      setPhase('error');
      setTranscribing(false);
      return;
    }

    const requestId = createRequestId();
    transcribingRef.current = true;
    activeRequestRef.current = requestId;

    setTranscribing(true);
    setPhase('probe');
    setPercent(0);
    setMessage('');
    setError(null);
    setLastResult(null);

    clearSubscription();
    try {
      const unsubscribe = client.onAsrProgress((payload: AsrProgressPayload) => {
        if (!payload || payload.requestId !== requestId) return;
        if (!mountedRef.current || activeRequestRef.current !== requestId) return;
        if (payload.phase) {
          setPhase(payload.phase);
        }
        if (typeof payload.percent === 'number') {
          setPercent(clampPercent(payload.percent));
        }
        if (typeof payload.message === 'string') {
          setMessage(payload.message);
        }
      });
      unsubscribeRef.current = typeof unsubscribe === 'function' ? unsubscribe : null;
    } catch (e) {
      console.error('订阅 ASR 进度失败:', e);
    }

    try {
      const result = await client.transcribeVideo({ videoPath, requestId });

      if (!mountedRef.current || activeRequestRef.current !== requestId) {
        return;
      }

      clearSubscription();
      activeRequestRef.current = null;
      transcribingRef.current = false;

      if (result?.canceled) {
        setTranscribing(false);
        setPhase('canceled');
        setMessage(result.error || '已取消转写');
        setError(null);
        return;
      }

      if (result?.success) {
        setTranscribing(false);
        setPhase('done');
        setPercent(100);
        setMessage(result.cached ? '已使用缓存' : '转写完成');
        setError(null);
        setLastResult({
          cueCount: result.cues?.length ?? 0,
          cached: Boolean(result.cached),
          text: result.text,
          model: result.model,
          chunks: result.chunks
        });
        return;
      }

      setTranscribing(false);
      setPhase('error');
      setError(result?.error || '转写失败');
    } catch (e) {
      if (!mountedRef.current || activeRequestRef.current !== requestId) {
        return;
      }
      clearSubscription();
      activeRequestRef.current = null;
      transcribingRef.current = false;
      setTranscribing(false);
      setPhase('error');
      setError((e as Error)?.message || '转写失败');
    }
  }, [videoPath, clearSubscription]);

  const cancelTranscribe = useCallback(async (): Promise<void> => {
    const requestId = activeRequestRef.current;
    if (!requestId) return;

    const client = getTranscribeClient();
    if (!client || typeof client.abortTranscribe !== 'function') return;

    if (mountedRef.current) {
      setMessage('正在取消...');
    }

    try {
      const result = await client.abortTranscribe(requestId);
      if (result && result.success === false && result.error) {
        console.warn('取消转写失败:', result.error);
      }
    } catch (e) {
      console.error('取消转写失败:', e);
    }
  }, []);

  return {
    transcribing,
    phase,
    percent,
    message,
    error,
    lastResult,
    startTranscribe,
    cancelTranscribe
  };
};

export default useTranscribe;
