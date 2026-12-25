import { useCallback, useEffect, useRef, useState } from 'react';
import { useVideo } from '../contexts/AppContext';
import { useListening } from '../contexts/ListeningContext';
import { useSubtitles } from '../contexts/SubtitleContext';
import { ipcClient } from '../services/ipcClient';
import type { SavedSentence, SentenceClip } from '../types/sentence';
import { findSentenceAtTime } from '../utils/sentenceTiming';
import { toEnglishSubtitleText } from '../utils/subtitleLanguage';
import type { SubtitleCue } from './useSubtitle';

type Busy = 'recognizing' | 'extracting' | 'opening' | 'saving' | null;

export interface SentenceStudy {
  clip: SentenceClip | null;
  busy: Busy;
  error: string;
  saved: SavedSentence[];
  savedLoading: boolean;
  savedError: string;
  isSaved: boolean;
  capture: () => Promise<void>;
  save: () => Promise<void>;
  openSaved: (sentence: SavedSentence) => Promise<void>;
  loadSaved: () => Promise<void>;
  editText: (text: string) => void;
  adjustClip: (startDelta: number, endDelta: number) => Promise<void>;
}

const errorMessage = (error: unknown, fallback: string): string =>
  (error as { message?: string } | null)?.message || fallback;

/** 只取严格位于句尾之后的下一条英文 cue；重叠字幕与中文轨不作为截断依据。 */
const findNextCueStart = (cues: readonly SubtitleCue[], sentenceEnd: number): number | undefined => {
  let next: number | undefined;
  for (const cue of cues) {
    if (!Number.isFinite(cue.start) || cue.start < sentenceEnd) continue;
    if (!toEnglishSubtitleText(cue.text)) continue;
    if (next === undefined || cue.start < next) next = cue.start;
  }
  return next;
};

export function useSentenceStudy(): SentenceStudy {
  const { videoPath, isLoaded, playerRef, duration } = useVideo();
  const { subtitles } = useSubtitles();
  const { exitAll } = useListening();
  const [clip, setClip] = useState<SentenceClip | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const busyRef = useRef<Busy>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<SavedSentence[]>([]);
  const [savedLoading, setSavedLoading] = useState(false);
  const [savedError, setSavedError] = useState('');
  const savedRequest = useRef(0);
  const sessionRef = useRef(0);
  const clipRequestRef = useRef(0);
  const videoPathRef = useRef(videoPath);
  const isLoadedRef = useRef(isLoaded);
  videoPathRef.current = videoPath;
  isLoadedRef.current = isLoaded;

  const updateBusy = useCallback((value: Busy) => {
    busyRef.current = value;
    setBusy(value);
  }, []);

  // A video switch (or a reload of the same path) starts a new study session.
  // In-flight work from the previous session must not repopulate the panel.
  useEffect(() => {
    sessionRef.current += 1;
    clipRequestRef.current += 1;
    busyRef.current = null;
    setBusy(null);
    setClip(null);
    setError('');
  }, [isLoaded, videoPath]);

  const loadSaved = useCallback(async () => {
    const request = ++savedRequest.current;
    setSavedLoading(true);
    setSavedError('');
    try {
      const result = await ipcClient.getSavedSentences();
      if (!result.success) throw new Error(result.error);
      if (request === savedRequest.current) {
        setSaved(result.sentences.map(sentence => ({ ...sentence, text: toEnglishSubtitleText(sentence.text) })));
      }
    } catch (e) {
      if (request === savedRequest.current) setSavedError(errorMessage(e, '收藏加载失败'));
    } finally {
      if (request === savedRequest.current) setSavedLoading(false);
    }
  }, []);

  const capture = useCallback(async () => {
    if (busyRef.current) return;
    const player = playerRef.current;
    if (!videoPath || !isLoaded || !player) {
      setError('请先打开视频');
      return;
    }

    const requestVideoPath = videoPath;
    const requestSession = sessionRef.current;
    const request = ++clipRequestRef.current;
    const isCurrent = (): boolean => request === clipRequestRef.current
      && requestSession === sessionRef.current
      && videoPathRef.current === requestVideoPath
      && isLoadedRef.current;
    let failureFallback = '提取单句失败';

    setError('');
    updateBusy('extracting');
    try {
      const time = player.currentTime();
      if (typeof time !== 'number' || !Number.isFinite(time)) throw new Error('无法获取视频播放位置');
      exitAll();
      player.pause();

      let cue = findSentenceAtTime(subtitles, time);
      let cueSource = subtitles;
      // 字幕存在但当前位置没有英文句子时，同样需要 ASR 回退。
      if (!cue) {
        updateBusy('recognizing');
        failureFallback = '语音识别失败';
        const startTime = Math.max(0, time - 10);
        const result = await ipcClient.transcribeVideo({
          videoPath: requestVideoPath,
          startTime,
          duration: time - startTime + 10,
          publishSubtitles: false
        });
        if (!isCurrent()) return;
        if (!result.success) throw new Error(result.error || '语音识别失败');
        cueSource = result.cues ?? [];
        cue = findSentenceAtTime(cueSource, time);
      }
      if (!isCurrent()) return;
      if (!cue) throw new Error('当前附近没有识别到句子，请将视频定位到一句话附近重试');

      const text = toEnglishSubtitleText(cue.text);
      if (!text) throw new Error('当前附近没有识别到英文句子，请将视频定位到英文句子后重试');

      updateBusy('extracting');
      failureFallback = '提取单句原声失败';
      const range = {
        videoPath: requestVideoPath,
        start: cue.start,
        end: duration > 0 ? Math.min(cue.end, duration) : cue.end
      };
      const nextCueStart = findNextCueStart(cueSource, cue.end);
      const result = await ipcClient.extractSentenceAudio({
        ...range,
        completeSentence: true,
        ...(nextCueStart !== undefined ? { nextCueStart } : {})
      });
      if (!isCurrent()) return;
      if (!result.success) throw new Error(result.error || '提取单句原声失败');
      setClip({ ...range, start: result.start, end: result.end, text, audioBase64: result.audioBase64 });
    } catch (e) {
      if (isCurrent()) setError(errorMessage(e, failureFallback));
    } finally {
      if (isCurrent()) updateBusy(null);
    }
  }, [duration, exitAll, isLoaded, playerRef, subtitles, updateBusy, videoPath]);

  const adjustClip = useCallback(async (startDelta: number, endDelta: number) => {
    const currentClip = clip;
    if (!currentClip || busyRef.current) return;
    const start = Math.max(0, Math.round((currentClip.start + startDelta) * 1000) / 1000);
    const end = Math.round((currentClip.end + endDelta) * 1000) / 1000;
    if (end - start < 0.2 || end - start > 60) return;

    const requestSession = sessionRef.current;
    const requestVideoPath = videoPathRef.current;
    const request = ++clipRequestRef.current;
    const isCurrent = (): boolean => request === clipRequestRef.current
      && requestSession === sessionRef.current
      && videoPathRef.current === requestVideoPath;

    setError('');
    updateBusy('extracting');
    try {
      const result = await ipcClient.extractSentenceAudio({ videoPath: currentClip.videoPath, start, end });
      if (!isCurrent()) return;
      if (!result.success) throw new Error(result.error || '微调单句音频失败');
      setClip({ ...currentClip, start: result.start, end: result.end, audioBase64: result.audioBase64 });
    } catch (e) {
      if (isCurrent()) setError(errorMessage(e, '微调单句音频失败'));
    } finally {
      if (isCurrent()) updateBusy(null);
    }
  }, [clip, updateBusy]);

  const openSaved = useCallback(async (sentence: SavedSentence) => {
    if (busyRef.current) return;
    const requestSession = sessionRef.current;
    const requestVideoPath = videoPathRef.current;
    const request = ++clipRequestRef.current;
    const isCurrent = (): boolean => request === clipRequestRef.current
      && requestSession === sessionRef.current
      && videoPathRef.current === requestVideoPath;

    setError('');
    updateBusy('opening');
    try {
      const result = await ipcClient.readSentenceAudio(sentence.id);
      if (!isCurrent()) return;
      if (!result.success) throw new Error(result.error || '读取收藏音频失败');
      const { id, videoPath, start, end, text } = sentence;
      setClip({
        id,
        videoPath,
        start,
        end,
        text: toEnglishSubtitleText(text),
        audioBase64: result.audioBase64
      });
    } catch (e) {
      if (isCurrent()) setError(errorMessage(e, '读取收藏音频失败'));
    } finally {
      if (isCurrent()) updateBusy(null);
    }
  }, [updateBusy]);

  const save = useCallback(async () => {
    const currentClip = clip;
    if (!currentClip || busyRef.current || !currentClip.text.trim()) return;
    const text = toEnglishSubtitleText(currentClip.text);
    if (!text) {
      setError('请填写英文句子');
      return;
    }

    const requestSession = sessionRef.current;
    const requestVideoPath = videoPathRef.current;
    const request = ++clipRequestRef.current;
    const isCurrent = (): boolean => request === clipRequestRef.current
      && requestSession === sessionRef.current
      && videoPathRef.current === requestVideoPath;

    setError('');
    updateBusy('saving');
    try {
      const result = await ipcClient.saveSentence({ ...currentClip, text });
      if (!isCurrent()) return;
      if (!result.success) throw new Error(result.error || '保存单句失败');
      const sentence = { ...result.sentence, text: toEnglishSubtitleText(result.sentence.text) || text };
      setClip({ ...currentClip, id: sentence.id, text: sentence.text });
      setSaved(previous => [sentence, ...previous.filter(item => item.id !== sentence.id)]);
      await loadSaved();
    } catch (e) {
      if (isCurrent()) setError(errorMessage(e, '保存单句失败'));
    } finally {
      if (isCurrent()) updateBusy(null);
    }
  }, [clip, loadSaved, updateBusy]);

  const editText = useCallback((text: string) => {
    const normalized = toEnglishSubtitleText(text);
    if (!busyRef.current && normalized) {
      setClip(previous => previous && !previous.id ? { ...previous, text: normalized } : previous);
    }
  }, []);

  const isSaved = Boolean(clip && saved.some(sentence => (!clip.id || sentence.id === clip.id) && sentence.videoPath === clip.videoPath
    && sentence.text === clip.text && sentence.start === clip.start && sentence.end === clip.end));

  return { clip, busy, error, saved, savedLoading, savedError, isSaved, capture, save, openSaved, loadSaved, editText, adjustClip };
}
