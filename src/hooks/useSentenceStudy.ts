import { useCallback, useRef, useState } from 'react';
import { useVideo } from '../contexts/AppContext';
import { useListening } from '../contexts/ListeningContext';
import { useSubtitles } from '../contexts/SubtitleContext';
import { ipcClient } from '../services/ipcClient';
import type { SavedSentence, SentenceClip } from '../types/sentence';
import { findSentenceAtTime } from '../utils/sentenceTiming';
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

/** 只取严格位于句尾之后的下一 cue；重叠字幕不作为截断依据。 */
const findNextCueStart = (cues: SubtitleCue[], sentenceEnd: number): number | undefined => {
  let next: number | undefined;
  for (const cue of cues) {
    if (Number.isFinite(cue.start) && cue.start >= sentenceEnd && (next === undefined || cue.start < next)) next = cue.start;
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

  const updateBusy = useCallback((value: Busy) => {
    busyRef.current = value;
    setBusy(value);
  }, []);

  const loadSaved = useCallback(async () => {
    const request = ++savedRequest.current;
    setSavedLoading(true);
    setSavedError('');
    try {
      const result = await ipcClient.getSavedSentences();
      if (!result.success) throw new Error(result.error);
      if (request === savedRequest.current) setSaved(result.sentences);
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
    setError('');
    updateBusy('extracting');
    try {
      const time = player.currentTime();
      if (typeof time !== 'number' || !Number.isFinite(time)) throw new Error('无法获取视频播放位置');
      exitAll();
      player.pause();

      let cue = findSentenceAtTime(subtitles, time);
      let cueSource = subtitles;
      // 字幕存在但当前位置落在空隙时，同样需要 ASR 回退。
      if (!cue || !/[A-Za-z]/.test(cue.text)) {
        updateBusy('recognizing');
        const startTime = Math.max(0, time - 10);
        const result = await ipcClient.transcribeVideo({
          videoPath, startTime, duration: time - startTime + 10, publishSubtitles: false
        });
        if (!result.success) throw new Error(result.error || '语音识别失败');
        cueSource = result.cues ?? [];
        cue = findSentenceAtTime(cueSource, time);
      }
      if (!cue) throw new Error('当前附近没有识别到句子，请将视频定位到一句话附近重试');

      updateBusy('extracting');
      const range = { videoPath, start: cue.start, end: duration > 0 ? Math.min(cue.end, duration) : cue.end };
      const nextCueStart = findNextCueStart(cueSource, cue.end);
      const result = await ipcClient.extractSentenceAudio({
        ...range,
        completeSentence: true,
        ...(nextCueStart !== undefined ? { nextCueStart } : {})
      });
      if (!result.success) throw new Error(result.error);
      setClip({ ...range, start: result.start, end: result.end, text: cue.text, audioBase64: result.audioBase64 });
    } catch (e) {
      setError(errorMessage(e, '提取单句失败'));
    } finally {
      updateBusy(null);
    }
  }, [duration, exitAll, isLoaded, playerRef, subtitles, updateBusy, videoPath]);

  const adjustClip = useCallback(async (startDelta: number, endDelta: number) => {
    if (!clip || busyRef.current) return;
    const start = Math.max(0, Math.round((clip.start + startDelta) * 1000) / 1000);
    const end = Math.round((clip.end + endDelta) * 1000) / 1000;
    if (end - start < 0.2 || end - start > 60) return;
    setError('');
    updateBusy('extracting');
    try {
      const result = await ipcClient.extractSentenceAudio({ videoPath: clip.videoPath, start, end });
      if (!result.success) throw new Error(result.error);
      setClip({ ...clip, start: result.start, end: result.end, audioBase64: result.audioBase64 });
    } catch (e) {
      setError(errorMessage(e, '微调单句音频失败'));
    } finally {
      updateBusy(null);
    }
  }, [clip, updateBusy]);

  const openSaved = useCallback(async (sentence: SavedSentence) => {
    if (busyRef.current) return;
    setError('');
    updateBusy('opening');
    try {
      const result = await ipcClient.readSentenceAudio(sentence.id);
      if (!result.success) throw new Error(result.error);
      const { id, videoPath, start, end, text } = sentence;
      setClip({ id, videoPath, start, end, text, audioBase64: result.audioBase64 });
    } catch (e) {
      setError(errorMessage(e, '读取收藏音频失败'));
    } finally {
      updateBusy(null);
    }
  }, [updateBusy]);

  const save = useCallback(async () => {
    if (!clip || busyRef.current || !clip.text.trim()) return;
    setError('');
    updateBusy('saving');
    try {
      const result = await ipcClient.saveSentence({ ...clip, text: clip.text.trim() });
      if (!result.success) throw new Error(result.error);
      const sentence = result.sentence;
      setClip({ ...clip, id: sentence.id, text: sentence.text });
      setSaved(previous => [sentence, ...previous.filter(item => item.id !== sentence.id)]);
      await loadSaved();
    } catch (e) {
      setError(errorMessage(e, '保存单句失败'));
    } finally {
      updateBusy(null);
    }
  }, [clip, loadSaved, updateBusy]);

  const editText = useCallback((text: string) => {
    if (!busyRef.current && text.trim()) {
      setClip(previous => previous && !previous.id ? { ...previous, text: text.trim() } : previous);
    }
  }, []);

  const isSaved = Boolean(clip && saved.some(sentence => (!clip.id || sentence.id === clip.id) && sentence.videoPath === clip.videoPath
    && sentence.text === clip.text && sentence.start === clip.start && sentence.end === clip.end));

  return { clip, busy, error, saved, savedLoading, savedError, isSaved, capture, save, openSaved, loadSaved, editText, adjustClip };
}
