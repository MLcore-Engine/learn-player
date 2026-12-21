import { useState, useEffect, useCallback, useRef } from 'react';
import { useVideo } from '../contexts/AppContext';
import { ipcClient } from '../services/ipcClient';

// 字幕条目的最小形态。主进程 loadSubtitle 已把 subtitle.parseSync 的原始输出
// （毫秒、嵌套在 data 里）归一化为扁平结构：start/end 为秒，已过滤非法项并按 start 升序。
export interface SubtitleCue {
  /** 起始时间（秒） */
  start: number;
  /** 结束时间（秒，开区间语义） */
  end: number;
  text: string;
  /** ASS alignment hints retained when converted SRT files contain override blocks. */
  position?: 'top' | 'middle';
}

interface SubtitleLoadedPayload {
  success: boolean;
  subtitles?: SubtitleCue[];
  videoPath?: string | null;
  error?: string;
}

const EMPTY_SUBTITLES: SubtitleCue[] = [];

export interface UseSubtitleResult {
  subtitles: SubtitleCue[];
  loading: boolean;
  error: string | null;
  selectAndLoadSubtitle: () => Promise<boolean>;
  loadSubtitle: (subtitlePath: string) => void;
}

export const useSubtitle = (): UseSubtitleResult => {
  const [loaded, setLoaded] = useState<{ videoPath: string | null; cues: SubtitleCue[] } | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const { videoPath } = useVideo();
  const videoPathRef = useRef(videoPath);
  videoPathRef.current = videoPath;
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const autoRequestRef = useRef(0);
  const subtitles = loaded && (loaded.videoPath === videoPath || loaded.videoPath === null) ? loaded.cues : EMPTY_SUBTITLES;

  useEffect(() => {
    const request = ++autoRequestRef.current;
    // A subtitle file selected before opening a video belongs to the next video.
    if (videoPath) setLoaded(previous => previous && previous.videoPath === null ? { ...previous, videoPath } : previous);
    setLoading(false);
    setError(null);
    const previous = loadedRef.current;
    if (!videoPath || !ipcClient.isAvailable() || (previous && (previous.videoPath === null || previous.videoPath === videoPath))) return;

    void ipcClient.findMatchingSubtitle(videoPath).then(subtitlePath => {
      if (!subtitlePath || request !== autoRequestRef.current || videoPathRef.current !== videoPath) return;
      setLoading(true);
      ipcClient.loadSubtitle(subtitlePath, videoPath);
    }).catch(error => console.warn('自动匹配字幕失败:', error));
    return () => { autoRequestRef.current++; };
  }, [videoPath]);

  useEffect(() => {
    if (!ipcClient.isAvailable()) return;

    const cleanup = ipcClient.onSubtitleLoaded((...args: unknown[]) => {
      const result = args[0] as SubtitleLoadedPayload | undefined;
      if (result?.videoPath && result.videoPath !== videoPathRef.current) return;
      autoRequestRef.current++;
      setLoading(false);

      if (result?.success) {
        setLoaded({ videoPath: videoPathRef.current, cues: result.subtitles ?? [] });
        setError(null);
      } else {
        setLoaded(null);
        setError(result?.error ?? '字幕加载失败');
      }
    });

    return () => cleanup && cleanup();
  }, []);

  const selectAndLoadSubtitle = useCallback(async (): Promise<boolean> => {
    if (!ipcClient.isAvailable()) {
      setError('Electron API不可用');
      return false;
    }

    autoRequestRef.current++;
    setLoading(true);

    try {
      const result = await ipcClient.selectSubtitle(videoPath ?? '');

      if (!result.success) {
        setLoading(false);
        if (!result.canceled) {
          setError(result.error ?? '选择字幕失败');
        }
        return false;
      }

      if (result.path) {
        ipcClient.loadSubtitle(result.path, videoPath);
      }
      return true;
    } catch (err) {
      setLoading(false);
      setError((err as Error).message);
      return false;
    }
  }, [videoPath]);

  const loadSubtitle = useCallback((subtitlePath: string): void => {
    if (!ipcClient.isAvailable() || !subtitlePath) {
      setError('无效的字幕路径或Electron API不可用');
      return;
    }

    autoRequestRef.current++;
    setLoading(true);
    ipcClient.loadSubtitle(subtitlePath, videoPathRef.current);
  }, []);

  return {
    subtitles,
    loading,
    error,
    selectAndLoadSubtitle,
    loadSubtitle
  };
};

export default useSubtitle;
