import { useCallback, useEffect, useState, useRef } from 'react';
import { useAI, useVideo } from '../contexts/AppContext';
import { useSubtitles } from '../contexts/SubtitleContext';
import aiService, { cancelAIStream } from '../services/aiService';
import { findCachedExplanation, saveExplanationCache } from '../services/highlightService';
import { EXPLANATION_PROMPT_VERSION } from '../types/ai';
import type { Language } from '../types/highlight';
import {
  buildExplanationContext,
  resolveExplanationLookupKind
} from '../utils/explanationContext';
import { useThrottledTextSetter } from './useThrottledTextSetter';

type OcrStatus = 'idle' | 'loading' | 'success' | 'error';

export interface OcrPayload {
  status?: 'loading' | 'error' | 'success';
  text?: string;
  error?: string;
}

export interface UseExplainFlowOptions {
  hasExternalSubtitles: boolean;
}

export interface UseExplainFlowResult {
  explainLoading: boolean;
  handleCloseModal: () => void;
  handleExplain: (lang: Language, selectedText: string, startTimeFromSubtitle?: number | null) => Promise<void>;
  handleOCRRecognize: (payload: string | OcrPayload) => void;
  cancelExplain: () => void;
  isVideoLoaded: boolean;
  ocrLoading: boolean;
  ocrModalOpen: boolean;
  ocrResult: string;
  ocrStatus: OcrStatus;
  ocrError: string;
}

const validTime = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

const useExplainFlow = ({ hasExternalSubtitles }: UseExplainFlowOptions): UseExplainFlowResult => {
  const [ocrModalOpen, setOcrModalOpen] = useState<boolean>(false);
  const [ocrResult, setOcrResult] = useState<string>('');
  const [ocrStatus, setOcrStatus] = useState<OcrStatus>('idle');
  const [ocrError, setOcrError] = useState<string>('');
  const [explainLoading, setExplainLoading] = useState<boolean>(false);
  // Every request/video/cancellation gets a generation; stale async work may
  // finish in the main process but must never write renderer state or records.
  const generationRef = useRef<number>(0);
  const inFlightRef = useRef<boolean>(false);
  const inFlightKeyRef = useRef<string | null>(null);
  const streamRequestIdRef = useRef<string | null>(null);
  const { setSelectedText, setExplanation, setLoading: setAiLoading } = useAI();
  const { isLoaded: isVideoLoaded, playerRef, videoPath } = useVideo();
  const { subtitles } = useSubtitles();
  const subtitlesRef = useRef(subtitles);
  subtitlesRef.current = subtitles;
  const streamText = useThrottledTextSetter(setExplanation);

  const cancelExplain = useCallback((): void => {
    generationRef.current++;
    inFlightRef.current = false;
    inFlightKeyRef.current = null;
    const requestId = streamRequestIdRef.current;
    streamRequestIdRef.current = null;
    if (requestId) void cancelAIStream(requestId);
    streamText.reset('');
    setSelectedText('');
    setExplainLoading(false);
    setAiLoading(false);
  }, [setAiLoading, setSelectedText, streamText]);

  // A response for the previous video must not replace the new video's UI or
  // increment its learning records, even if the old stream is still running.
  useEffect(() => { cancelExplain(); }, [videoPath, cancelExplain]);

  useEffect(() => () => {
    generationRef.current++;
    const requestId = streamRequestIdRef.current;
    streamRequestIdRef.current = null;
    if (requestId) void cancelAIStream(requestId);
  }, []);

  const handleOCRRecognize = useCallback(
    (payload: string | OcrPayload): void => {
      cancelExplain();
      if (typeof payload === 'string') {
        setOcrStatus('success');
        setOcrError('');
        setOcrResult(payload);
        setOcrModalOpen(true);
        return;
      }

      if (payload?.status === 'loading') {
        setOcrStatus('loading');
        setOcrError('');
        return;
      }

      if (payload?.status === 'error') {
        const errorMessage = payload.error || '识别失败: 未知错误';
        setOcrStatus('error');
        setOcrError(errorMessage);
        setOcrResult(errorMessage);
        setOcrModalOpen(true);
        return;
      }

      const recognizedText = payload?.text || '';

      if (hasExternalSubtitles && playerRef.current) {
        try {
          const player = playerRef.current as unknown as {
            textTracks?: () => {
              length: number;
              [index: number]: { label?: string; activeCues?: { length: number; [i: number]: { text: string } } };
            };
          };
          if (player && player.textTracks) {
            const tracks = player.textTracks();
            for (let i = 0; i < tracks.length; i++) {
              const track = tracks[i];
              if (track.label === '外挂字幕' && track.activeCues && track.activeCues.length > 0) {
                const text = track.activeCues[0].text;
                setOcrStatus('success');
                setOcrError('');
                setOcrResult(text);
                setOcrModalOpen(true);
                return;
              }
            }
          }
        } catch (error) {
          console.error('获取字幕轨道失败:', error);
          setOcrStatus('error');
          setOcrError('获取字幕轨道失败');
          setOcrResult('获取字幕轨道失败，请重试');
          setOcrModalOpen(true);
          return;
        }
      }
      setOcrStatus('success');
      setOcrError('');
      setOcrResult(recognizedText);
      setOcrModalOpen(true);
    },
    [cancelExplain, hasExternalSubtitles, playerRef]
  );

  const handleExplain = useCallback(
    async (lang: Language, selectedText: string, startTimeFromSubtitle?: number | null): Promise<void> => {
      const text = (selectedText || ocrResult).trim();
      if (!text) {
        alert('没有可解释的文字');
        return;
      }

      const requestKey = JSON.stringify([videoPath || '', lang, text, startTimeFromSubtitle ?? null]);
      // Preserve double-click protection, but allow a different language or
      // selection to supersede the old request instead of leaving its stale answer.
      if (inFlightRef.current && inFlightKeyRef.current === requestKey) return;
      if (inFlightRef.current) {
        generationRef.current++;
        const previousRequestId = streamRequestIdRef.current;
        streamRequestIdRef.current = null;
        if (previousRequestId) void cancelAIStream(previousRequestId);
        inFlightRef.current = false;
      }

      inFlightRef.current = true;
      inFlightKeyRef.current = requestKey;
      const gen = ++generationRef.current;
      const requestVideoPath = videoPath || '';

      setExplainLoading(true);
      setAiLoading(true);
      setSelectedText(text);
      try {
        streamText.reset('');
        const player = playerRef.current as unknown as { currentTime?: () => number } | null;
        let playbackTime: number | null = null;
        try {
          playbackTime = validTime(player?.currentTime?.());
        } catch (error) {
          console.warn('读取播放时间失败，使用字幕选择时间:', error);
        }
        // Explicit subtitle selection wins; otherwise use actual playback.
        const currentTime = validTime(startTimeFromSubtitle) ?? playbackTime;
        const context = buildExplanationContext(subtitlesRef.current, currentTime);
        if (!context.sentence && startTimeFromSubtitle == null && ocrStatus === 'success' && ocrResult.includes(text)) {
          context.sentence = ocrResult;
        }
        const lookupKind = resolveExplanationLookupKind(text, context);

        // Cache reads must also work without credentials. Failure to resolve
        // configuration degrades to the configured default model, never blocks
        // an otherwise valid cached/offline explanation.
        let model = aiService.getConfiguredModel();
        try {
          const config = await aiService.getApiConfig({ requireApiKey: false });
          model = config.model || model;
        } catch (error) {
          console.warn('读取 AI 模型配置失败，使用默认缓存模型:', error);
        }
        if (gen !== generationRef.current) return;

        const identity = {
          context,
          language: lang,
          model,
          promptVersion: EXPLANATION_PROMPT_VERSION,
          origin: 'ai' as const,
          lookupKind
        };
        let cached: string | null = null;
        try {
          cached = await findCachedExplanation(requestVideoPath, text, identity);
        } catch (error) {
          console.error('讲解缓存查询失败，降级为实时请求:', error);
        }
        if (gen !== generationRef.current) return;

        if (cached) {
          streamText.flush();
          setExplanation(cached);
          const saved = await saveExplanationCache({
            videoPath: requestVideoPath,
            text,
            ...identity,
            explanation: cached,
            startTime: currentTime
          });
          if (saved.error) console.error('缓存命中后更新生词本失败:', saved.error);
          return;
        }

        const explanation = await aiService.streamExplanation(
          text,
          {
            onStart: (requestId: string) => {
              if (gen !== generationRef.current) {
                void cancelAIStream(requestId);
                return;
              }
              streamRequestIdRef.current = requestId;
            },
            onDelta: (_piece: string, full: string) => {
              if (gen !== generationRef.current) return;
              streamText.push(full);
            }
          },
          {
            language: lang,
            videoPath: requestVideoPath || undefined,
            currentTime,
            context,
            lookupKind,
            model
          }
        );

        if (gen !== generationRef.current) return;
        streamText.flush();
        setExplanation(explanation);

        // One atomic cache + highlight UPSERT per completed lookup. Cache
        // failures do not hide a successful AI answer from the user.
        const saved = await saveExplanationCache({
          videoPath: requestVideoPath,
          text,
          ...identity,
          explanation,
          startTime: currentTime
        });
        if (saved.error) console.error('自动保存生词本失败:', saved.error);
      } catch (error) {
        console.error('AI解释失败:', error);
        if (gen === generationRef.current) {
          setSelectedText('');
          streamText.reset('');
        }
      } finally {
        if (gen === generationRef.current) {
          inFlightRef.current = false;
          inFlightKeyRef.current = null;
          streamRequestIdRef.current = null;
          streamText.flush();
          setAiLoading(false);
          setExplainLoading(false);
        }
      }
    },
    [ocrResult, ocrStatus, setAiLoading, setExplanation, setSelectedText, playerRef, videoPath, streamText]
  );

  const handleCloseModal = useCallback((): void => {
    setOcrModalOpen(false);
    setOcrResult('');
    setOcrStatus('idle');
    setOcrError('');
    setExplainLoading(false);
  }, []);

  return {
    explainLoading,
    handleCloseModal,
    handleExplain,
    handleOCRRecognize,
    cancelExplain,
    isVideoLoaded,
    ocrLoading: ocrStatus === 'loading',
    ocrModalOpen,
    ocrResult,
    ocrStatus,
    ocrError
  };
};

export default useExplainFlow;
