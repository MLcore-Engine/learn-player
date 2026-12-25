import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAI, useTimeStats, useVideo } from '../contexts/AppContext';
import { useSubtitles } from '../contexts/SubtitleContext';
import { ipcClient } from '../services/ipcClient';
import { EMPTY_LIVE_SNAPSHOT, type LiveSettings, type LiveShowcase, type LiveSnapshot } from '../types/live';
import type { DailyLearningStat } from '../types/highlight';
import { formatLocalDate } from '../utils/localDate';
import { createLiveCueLookup, liveTranscript, splitBilingualCue } from '../utils/liveSubtitles';
import { buildLiveSnapshot, livePresentationKey } from '../utils/liveSnapshot';

const SAMPLE_INTERVAL_MS = 250;

interface UseLiveSnapshotOptions {
  settings: LiveSettings;
  outputOpen: boolean;
  portrait: boolean;
  dictationActive: boolean;
  showcase?: LiveShowcase;
}

function todayCount(result: DailyLearningStat[] | { error: string }, date: string): number | null {
  if (!Array.isArray(result)) return null;
  const today = result.find(day => day.date === date);
  return today && Number.isFinite(today.count) ? Math.max(0, today.count) : null;
}

/**
 * Samples the existing player without controlling it. Portrait mode refreshes its
 * local presentation at 4 Hz; desktop only publishes while an output is open.
 */
export function useLiveSnapshot({ settings, outputOpen, portrait, dictationActive, showcase }: UseLiveSnapshotOptions): LiveSnapshot {
  const { playerRef, videoRef } = useVideo();
  const { selectedText, explanation, loading: explaining } = useAI();
  const { totalTime, sessionTime } = useTimeStats();
  const { rawSubtitles } = useSubtitles();
  const lookupCue = useMemo(() => createLiveCueLookup(rawSubtitles), [rawSubtitles]);
  const [snapshot, setSnapshot] = useState<LiveSnapshot>(EMPTY_LIVE_SNAPSHOT);
  const [todayLearned, setTodayLearned] = useState<number | null>(null);
  const lastPublishedRef = useRef(0);
  const presentationKeyRef = useRef('');
  const seekRevisionRef = useRef(0);
  const previousHiddenRef = useRef(false);
  const attachedPlayerRef = useRef<unknown>(null);
  const detachEventsRef = useRef<(() => void) | null>(null);
  const latestRef = useRef({ playerRef, videoRef, selectedText, explanation, explaining, totalTime, sessionTime, rawSubtitles, lookupCue, settings, outputOpen, portrait, dictationActive, todayLearned, showcase });
  latestRef.current = { playerRef, videoRef, selectedText, explanation, explaining, totalTime, sessionTime, rawSubtitles, lookupCue, settings, outputOpen, portrait, dictationActive, todayLearned, showcase };

  const publish = useCallback((urgent = false): void => {
    const latest = latestRef.current;
    if (!latest.portrait && !latest.outputOpen) return;
    const now = Date.now();
    // Coalesce event bursts and state changes into the same 4 Hz budget.
    const hidden = latest.dictationActive || latest.settings.privacy;
    if (!urgent && hidden === previousHiddenRef.current && now - lastPublishedRef.current < SAMPLE_INTERVAL_MS) return;
    previousHiddenRef.current = hidden;
    lastPublishedRef.current = now;
    const player = latest.playerRef.current as unknown as {
      currentTime?: () => number;
      duration?: () => number;
      paused?: () => boolean;
      ended?: () => boolean;
      playbackRate?: () => number;
      currentSrc?: () => string;
    } | null;
    const video = latest.videoRef.current;
    let position = 0;
    let duration = 0;
    let playing = false;
    let rate = 1;
    let mediaUrl: string | null = null;
    try { position = player?.currentTime?.() ?? video?.currentTime ?? 0; } catch { position = video?.currentTime ?? 0; }
    try { duration = player?.duration?.() ?? video?.duration ?? 0; } catch { duration = video?.duration ?? 0; }
    try { playing = player ? !(player.paused?.() ?? true) && !(player.ended?.() ?? false) : Boolean(video && !video.paused && !video.ended); } catch { playing = false; }
    try { rate = player?.playbackRate?.() ?? video?.playbackRate ?? 1; } catch { rate = 1; }
    try { mediaUrl = player?.currentSrc?.() || video?.currentSrc || null; } catch { mediaUrl = video?.currentSrc || null; }
    // paused=false also occurs while seeking or waiting for data. Do not
    // extrapolate an advancing presenter clock until it has future frames.
    if (video && (video.seeking || video.readyState < 3)) playing = false;
    const cue = latest.lookupCue(position);
    const bilingual = splitBilingualCue(cue);
    const concealed = latest.dictationActive;
    const next = buildLiveSnapshot({
      mediaUrl: concealed ? null : mediaUrl,
      position,
      duration,
      playing: concealed ? false : playing,
      rate,
      observedAt: now,
      seekRevision: seekRevisionRef.current,
      english: concealed ? '' : bilingual.english,
      translation: concealed ? '' : bilingual.translation,
      selectedText: concealed ? '' : latest.selectedText,
      explanation: concealed ? '' : latest.explanation,
      explaining: concealed ? false : latest.explaining,
      todaySeconds: concealed ? 0 : latest.sessionTime,
      totalSeconds: concealed ? 0 : latest.totalTime,
      todayLearned: concealed ? null : latest.todayLearned,
      hidden: concealed,
      settings: latest.settings,
      showcase: latest.showcase && { ...latest.showcase, transcript: liveTranscript(latest.rawSubtitles, position, latest.settings.showTranslation) }
    });
    // The desktop controller does not render the live stage. Keep transport
    // heartbeats out of the large React tree when the OBS output alone is open.
    if (latest.portrait) {
      const key = livePresentationKey(next);
      if (key !== presentationKeyRef.current) {
        presentationKeyRef.current = key;
        setSnapshot(next);
      }
    }
    if (latest.outputOpen && ipcClient.isAvailable()) {
      const api = ipcClient as unknown as { publishLiveSnapshot?: (value: LiveSnapshot) => void };
      try { api.publishLiveSnapshot?.(next); } catch { /* Output disconnect must not affect playback. */ }
    }
  }, []);

  // Attach once per actual player instance; switching modes never replaces it.
  useEffect(() => {
    if (!outputOpen && !portrait) return;
    const timer = window.setInterval((): void => {
      const player = latestRef.current.playerRef.current;
      if (player !== attachedPlayerRef.current) {
        detachEventsRef.current?.();
        attachedPlayerRef.current = player;
        detachEventsRef.current = null;
        if (player) {
          const events = ['play', 'playing', 'pause', 'ended', 'ratechange', 'loadedmetadata', 'seeked', 'waiting'];
          const onEvent = () => publish(true);
          const onSeek = () => { seekRevisionRef.current++; publish(true); };
          const p = player as unknown as { on?: (event: string, handler: () => void) => void; off?: (event: string, handler: () => void) => void };
          try {
            for (const event of events) p.on?.(event, onEvent);
            p.on?.('seeking', onSeek);
            detachEventsRef.current = () => {
              for (const event of events) p.off?.(event, onEvent);
              p.off?.('seeking', onSeek);
            };
          } catch { /* Native fallback is sampled by the interval below. */ }
        }
      }
      publish();
    }, SAMPLE_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
      detachEventsRef.current?.();
      detachEventsRef.current = null;
      attachedPlayerRef.current = null;
    };
  }, [publish, outputOpen, portrait]);

  // Publish privacy changes immediately; other content changes share the sampling budget.
  useEffect(() => { publish(true); }, [publish, outputOpen, portrait, dictationActive, settings.privacy, showcase?.feature]);
  useEffect(() => { publish(); }, [publish, settings, selectedText, explanation, explaining, sessionTime, totalTime, todayLearned]);

  useEffect(() => {
    const active = (outputOpen || portrait) && settings.showStats && !settings.privacy;
    if (!active || !ipcClient.isAvailable()) {
      setTodayLearned(null);
      return undefined;
    }
    let alive = true;
    let inFlight = false;
    const refresh = async (): Promise<void> => {
      if (inFlight) return;
      inFlight = true;
      const date = formatLocalDate();
      try {
        const result = await ipcClient.getDailyLearningStats({ days: 1, endDate: date });
        if (alive) setTodayLearned(todayCount(result, date));
      } catch {
        if (alive) setTodayLearned(null);
      } finally {
        inFlight = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 60_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [outputOpen, portrait, settings.showStats, settings.privacy]);

  // A newly completed AI lookup changes today's real learning count once.
  const wasExplainingRef = useRef(explaining);
  useEffect(() => {
    const completed = wasExplainingRef.current && !explaining;
    wasExplainingRef.current = explaining;
    if (!completed || (!outputOpen && !portrait) || !settings.showStats || settings.privacy) return;
    let alive = true;
    const date = formatLocalDate();
    void ipcClient.getDailyLearningStats({ days: 1, endDate: date }).then(result => {
      if (alive) setTodayLearned(todayCount(result, date));
    }).catch(() => { if (alive) setTodayLearned(null); });
    return () => { alive = false; };
  }, [explaining, outputOpen, portrait, settings.showStats, settings.privacy]);

  return snapshot;
}

export default useLiveSnapshot;
