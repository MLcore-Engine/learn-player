import React, { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type Player from 'video.js/dist/types/player';
import { useVideo } from '../contexts/AppContext';
import { useSubtitles } from '../contexts/SubtitleContext';
import { recognizeSubtitleFromVideo } from '../utils/ocr';
import { extractSubtitleAtTime, isSamePlaybackPosition } from '../utils/subtitleLookup';
import type { OcrPayload } from '../hooks/useExplainFlow';

export interface SubtitleOCRResultPayload extends OcrPayload {
  /** Cue start time, or the captured frame time for OCR fallback. */
  startTime?: number | null;
}

export interface SubtitleOCRProps {
  videoRef: MutableRefObject<HTMLVideoElement | null>;
  onRecognize?: (payload: string | SubtitleOCRResultPayload) => void;
  isLoading?: boolean;
  hasExternalSubtitles?: boolean;
  videoReady?: boolean;
}

const readCurrentTime = (
  video: HTMLVideoElement,
  player: Player | null
): number => {
  const nativeTime = video.currentTime;
  if (Number.isFinite(nativeTime)) return nativeTime;
  const playerTime = (player as unknown as { currentTime?: () => number } | null)?.currentTime?.();
  return typeof playerTime === 'number' && Number.isFinite(playerTime) ? playerTime : Number.NaN;
};

const pauseVideo = (video: HTMLVideoElement, player: Player | null): void => {
  try {
    (player as unknown as { pause?: () => void } | null)?.pause?.();
  } catch (error) {
    console.warn('暂停播放器失败:', error);
  }
  try { video.pause(); } catch (error) { console.warn('暂停视频元素失败:', error); }
};

const SubtitleOCR = React.memo<SubtitleOCRProps>(
  ({ videoRef, onRecognize, isLoading: externalLoading, hasExternalSubtitles, videoReady }) => {
    const [internalLoading, setInternalLoading] = useState<boolean>(false);
    const loading = externalLoading !== undefined ? externalLoading : internalLoading;
    const { duration, isLoaded, playerRef, videoPath } = useVideo();
    const { subtitles } = useSubtitles();
    const isVideoReady = videoReady ?? (isLoaded || duration > 0);
    const canExtractCue = Boolean(hasExternalSubtitles || subtitles.length > 0);

    const onRecognizeRef = useRef(onRecognize);
    onRecognizeRef.current = onRecognize;
    const subtitlesRef = useRef(subtitles);
    subtitlesRef.current = subtitles;
    const videoPathRef = useRef(videoPath);
    videoPathRef.current = videoPath;
    const requestRef = useRef(0);
    const inFlightRef = useRef(false);

    // A response from the previous video must never populate the current panel.
    useEffect(() => {
      if (!inFlightRef.current) return;
      inFlightRef.current = false;
      requestRef.current++;
      setInternalLoading(false);
      onRecognizeRef.current?.({ status: 'error', error: '视频已切换，请重新提取字幕' });
    }, [videoPath]);

    useEffect(() => () => {
      requestRef.current++;
      inFlightRef.current = false;
    }, []);

    const handleRecognize = useCallback(async (): Promise<void> => {
      if (inFlightRef.current) return;
      const video = videoRef.current;
      if (!isVideoReady) {
        onRecognizeRef.current?.({ status: 'error', error: '请先加载视频' });
        return;
      }
      if (!video) {
        onRecognizeRef.current?.({ status: 'error', error: '视频元素不可用' });
        return;
      }

      const request = ++requestRef.current;
      inFlightRef.current = true;
      const path = videoPathRef.current;
      const capturedTime = readCurrentTime(video, playerRef.current);
      if (!Number.isFinite(capturedTime)) {
        inFlightRef.current = false;
        onRecognizeRef.current?.({ status: 'error', error: '无法获取当前播放位置，请稍后重试' });
        return;
      }

      pauseVideo(video, playerRef.current);

      // Loaded SRT/VTT/ASR cues are authoritative: no screenshot, delay or API.
      const direct = extractSubtitleAtTime(subtitlesRef.current, capturedTime);
      if (direct) {
        inFlightRef.current = false;
        onRecognizeRef.current?.({ status: 'success', ...direct });
        return;
      }

      const isCurrent = (): boolean => request === requestRef.current
        && videoRef.current === video
        && videoPathRef.current === path
        && isSamePlaybackPosition(capturedTime, readCurrentTime(video, playerRef.current));

      if (!video.videoWidth || !video.videoHeight) {
        inFlightRef.current = false;
        onRecognizeRef.current?.({
          status: 'error',
          error: '当前字幕时间没有可提取的字幕，且视频画面尚未就绪，请稍后重试'
        });
        return;
      }

      onRecognizeRef.current?.({ status: 'loading' });
      if (externalLoading === undefined) setInternalLoading(true);

      try {
        // Give the paused frame a chance to paint before falling back to OCR.
        await new Promise<void>(resolve => window.setTimeout(resolve, 200));
        if (!isCurrent()) {
          if (request === requestRef.current) {
            onRecognizeRef.current?.({ status: 'error', error: '播放位置已变化，请重新提取字幕' });
          }
          return;
        }
        const lateDirectCue = extractSubtitleAtTime(subtitlesRef.current, capturedTime);
        if (lateDirectCue) {
          onRecognizeRef.current?.({ status: 'success', ...lateDirectCue });
          return;
        }

        const result = (await recognizeSubtitleFromVideo(video, capturedTime)).trim();
        if (!isCurrent()) {
          if (request === requestRef.current) {
            onRecognizeRef.current?.({ status: 'error', error: '播放位置已变化，识别结果已丢弃' });
          }
          return;
        }
        if (!result) {
          onRecognizeRef.current?.({
            status: 'error',
            error: '当前时间没有可提取的字幕，画面中也未检测到字幕；请播放到有字幕的画面后重试'
          });
        } else {
          onRecognizeRef.current?.({ status: 'success', text: result, startTime: capturedTime });
        }
      } catch (error) {
        if (request !== requestRef.current) return;
        if (!isCurrent()) {
          onRecognizeRef.current?.({ status: 'error', error: '播放位置已变化，请重新提取字幕' });
          return;
        }
        console.error('OCR 识别失败', error);
        onRecognizeRef.current?.({
          status: 'error',
          error: `识别失败: ${(error as Error)?.message || '未知错误'}`
        });
      } finally {
        if (request === requestRef.current) {
          inFlightRef.current = false;
          if (externalLoading === undefined) setInternalLoading(false);
        }
      }
    }, [externalLoading, isVideoReady, playerRef, videoRef]);

    return (
      <div className="subtitle-ocr">
        <button
          type="button"
          onClick={() => void handleRecognize()}
          disabled={loading || !isVideoReady}
          style={{
            width: '100%',
            padding: '8px 0',
            borderRadius: 8,
            border: '1px solid #d8e7e3',
            background: '#f6faf9',
            color: '#087f73',
            fontWeight: 600,
            fontSize: 14,
            letterSpacing: 1,
            boxShadow: 'none',
            transition: 'background 0.2s, color 0.2s',
            cursor: loading || !isVideoReady ? 'not-allowed' : 'pointer',
            opacity: loading || !isVideoReady ? 0.7 : 1
          }}
        >
          {loading ? '处理中...' : !isVideoReady ? '视频加载...' : canExtractCue ? '提取字幕' : '识别字幕'}
        </button>
      </div>
    );
  }
);

SubtitleOCR.displayName = 'SubtitleOCR';

export default SubtitleOCR;
