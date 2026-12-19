import { useCallback, useEffect, useRef, useState } from 'react';
import { ipcClient } from '../services/ipcClient';
import type { PlaybackEvent, WatchTime } from '../types/ipc';
import { formatLocalDate } from '../utils/localDate';
import { PlaybackTracker, type PlaybackSource } from '../utils/playbackTracker';

/** Periodic writes plus a synchronous final flush; retry the same event IDs on failure. */
export function usePlaybackAccounting() {
  const [stats, setStats] = useState({ totalTime: 0, sessionTime: 0 });
  const pendingRef = useRef<PlaybackEvent[]>([]);
  const inFlightRef = useRef(false);
  const resultVersionRef = useRef(0);
  const trackerRef = useRef<PlaybackTracker | null>(null);

  const applyStats = useCallback((result: WatchTime) => {
    resultVersionRef.current++;
    setStats({ totalTime: result.totalTime, sessionTime: result.sessionTime });
  }, []);

  const drain = useCallback(async (): Promise<void> => {
    if (inFlightRef.current || !ipcClient.isAvailable() || pendingRef.current.length === 0) return;
    inFlightRef.current = true;
    try {
      while (pendingRef.current.length) {
        const events = [...pendingRef.current];
        const version = resultVersionRef.current;
        const result = await ipcClient.recordPlayback(events);
        if (!result.success) throw new Error(result.error);
        const ids = new Set(events.map(event => event.id));
        pendingRef.current = pendingRef.current.filter(event => !ids.has(event.id));
        if (resultVersionRef.current === version) applyStats(result);
      }
    } catch (error) {
      console.warn('学习计时稍后重试:', error);
    } finally {
      inFlightRef.current = false;
    }
  }, [applyStats]);

  if (!trackerRef.current) {
    trackerRef.current = new PlaybackTracker(event => {
      if (!ipcClient.isAvailable()) return;
      pendingRef.current.push(event);
      void drain();
    });
  }

  const registerMedia = useCallback((media: HTMLMediaElement, source: PlaybackSource) =>
    trackerRef.current!.attach(media, source), []);

  useEffect(() => {
    if (!ipcClient.isAvailable()) return undefined;
    let alive = true;
    let day = formatLocalDate();
    const refresh = async () => {
      const version = resultVersionRef.current;
      try {
        const result = await ipcClient.getWatchTime('');
        if (alive && version === resultVersionRef.current && !inFlightRef.current) applyStats(result);
      } catch (error) {
        console.warn('读取学习时长失败:', error);
      }
    };
    void refresh();
    const timer = window.setInterval(() => {
      trackerRef.current?.flush();
      void drain();
      const today = formatLocalDate();
      if (today !== day && !inFlightRef.current && pendingRef.current.length === 0) void refresh();
      day = today;
    }, 5000);

    const finalFlush = () => {
      trackerRef.current?.flush();
      if (!pendingRef.current.length) return;
      try {
        const result = ipcClient.flushPlayback([...pendingRef.current]);
        if (result.success) {
          pendingRef.current = [];
          applyStats(result);
        }
      } catch (error) {
        console.error('退出时保存学习时长失败:', error);
      }
    };
    window.addEventListener('beforeunload', finalFlush);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener('beforeunload', finalFlush);
      finalFlush();
    };
  }, [applyStats, drain]);

  return { ...stats, registerMedia };
}
