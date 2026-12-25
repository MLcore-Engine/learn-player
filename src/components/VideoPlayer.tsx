import React, { useRef, useEffect, useState, useCallback, type MutableRefObject } from 'react';
import 'video.js/dist/video-js.css';
import type Player from 'video.js/dist/types/player';
import { ipcClient } from '../services/ipcClient';
import type { PrepareVideoResult } from '../types/ipc';
import useVideoJsPlayer from '../hooks/useVideoJsPlayer';
import type { SubtitleCue } from '../hooks/useSubtitle';

export type PlayerReadyInfo = {
  isPlaying: boolean;
  hasExternalSubtitles: boolean;
};

export interface VideoPlayerProps {
  videoPath: string | null | undefined;
  onTimeUpdate?: (seconds: number) => void;
  onSubtitleSelect?: (text: string, startTime: number) => void;
  onPlayerReady?: (player: Player, info?: PlayerReadyInfo) => (() => void) | void;
  videoRef?: MutableRefObject<HTMLVideoElement | null>;
  subtitles?: SubtitleCue[];
  isConverting?: boolean;
  onConversionStateChange?: (converting: boolean) => void;
  /** Keep the same track/player but suppress its DOM cue rendering in portrait. */
  hideSubtitles?: boolean;
}

/** 清空 TextTrack 已添加的 cues（先快照再删除，避免边遍历活列表边删除） */
const clearTrackCues = (track: TextTrack): void => {
  try {
    track.mode = 'disabled';
    const existing = track.cues ? Array.from(track.cues) : [];
    for (const cue of existing) {
      try {
        track.removeCue(cue);
      } catch (e) {
        console.warn('移除cue失败:', e);
      }
    }
  } catch (e) {
    console.warn('清空字幕轨道时出错:', e);
  }
};

/**
 * 视频播放器组件
 * 负责视频的播放和控制
 */
const VideoPlayer = React.memo<VideoPlayerProps>(
  ({
    videoPath,
    onTimeUpdate,
    onSubtitleSelect,
    onPlayerReady,
    videoRef,
    subtitles,
    isConverting: externalIsConverting,
    onConversionStateChange,
    hideSubtitles = false
  }) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const onTimeUpdateRef = useRef<((seconds: number) => void) | undefined>(onTimeUpdate);
    const onPlayerReadyRef = useRef<((player: Player, info?: PlayerReadyInfo) => (() => void) | void) | undefined>(
      onPlayerReady
    );
    const onSubtitleSelectRef = useRef<((text: string, startTime: number) => void) | undefined>(onSubtitleSelect);
    const subtitleTrackRef = useRef<TextTrack | null>(null);
    const subtitleCueHandlerRef = useRef<(() => void) | null>(null);
    const previousTrackModeRef = useRef<TextTrackMode | null>(null);
    const subtitlesRef = useRef<SubtitleCue[] | undefined>(subtitles);
    const conversionRequestRef = useRef(0);
    const currentPathRef = useRef(videoPath);
    currentPathRef.current = videoPath;

    const [internalIsConverting, setInternalIsConverting] = useState<boolean>(false);
    const [playerReadyVersion, setPlayerReadyVersion] = useState(0);
    const isConverting = externalIsConverting !== undefined ? externalIsConverting : internalIsConverting;
    const setIsConverting = onConversionStateChange || setInternalIsConverting;

    onTimeUpdateRef.current = onTimeUpdate;
    onPlayerReadyRef.current = (player, info) => {
      setPlayerReadyVersion(version => version + 1);
      return onPlayerReady?.(player, info);
    };
    onSubtitleSelectRef.current = onSubtitleSelect;

    const handleVideoConversion = useCallback(
      async (inputPath: string): Promise<PrepareVideoResult> => {
        const request = ++conversionRequestRef.current;
        const isCurrent = () => request === conversionRequestRef.current && currentPathRef.current === inputPath;
        setIsConverting(true);
        try {
          if (!window.electronAPI?.prepareVideo) {
            console.warn('Electron API不可用，跳过视频转换');
            alert('当前环境不支持视频转换，将直接播放原视频');
            return { success: true, path: inputPath, converted: false };
          }

          const result = await ipcClient.prepareVideo(inputPath);
          if (result && result.success === false) {
            throw new Error(result.error || '视频处理失败');
          }
          const resultPath = result?.path ?? inputPath;
          const converted = (result as { converted?: boolean })?.converted;
          console.log('【VideoPlayer】视频处理结果:', { resultPath, converted });
          return { ...result, path: resultPath };
        } catch (error) {
          console.error('视频格式处理错误:', error);
          if (isCurrent()) alert((error as Error).message || '视频处理失败');
          throw error;
        } finally {
          if (isCurrent()) setIsConverting(false);
        }
      },
      [setIsConverting]
    );

    useEffect(() => () => { conversionRequestRef.current++; }, []);

    useEffect(() => {
      subtitlesRef.current = subtitles;
    }, [subtitles]);

    const getPlayerReadyInfo = useCallback(
      (player: Player): PlayerReadyInfo => {
        const p = player as unknown as { paused: () => boolean };
        return {
          isPlaying: player ? !p.paused() : false,
          hasExternalSubtitles: Boolean(subtitlesRef.current && subtitlesRef.current.length > 0)
        };
      },
      []
    );

    const { playerRef, playerInitializedRef } = useVideoJsPlayer({
      videoPath,
      containerRef,
      videoRef,
      onTimeUpdateRef,
      onPlayerReadyRef,
      getPlayerReadyInfo,
      handleVideoConversion
    });

    useEffect(() => {
      const player = playerRef.current;
      if (!player || !playerInitializedRef.current) return;

      console.log('【VideoPlayer】subtitles effect, count=', subtitles?.length);

      const detachCueHandler = (): void => {
        if (subtitleTrackRef.current && subtitleCueHandlerRef.current) {
          try {
            subtitleTrackRef.current.removeEventListener('cuechange', subtitleCueHandlerRef.current);
          } catch (e) {
            console.warn('移除cuechange监听失败:', e);
          }
        }
        subtitleCueHandlerRef.current = null;
      };
      const cleanup = (): void => {
        detachCueHandler();
        subtitleTrackRef.current = null;
      };

      try {
        detachCueHandler();
        subtitleTrackRef.current = null;

        const p = player as unknown as {
          textTracks?: () => TextTrackList;
          addTextTrack?: (kind: string, label: string, lang: string) => TextTrack;
        };
        const tracks = p.textTracks?.();

        // video.js 8 的 Player 没有 removeTextTrack，只能复用同一个外挂字幕轨道，
        // 否则每次切换字幕都会在 TextTrackList 里累积新轨道。
        let reusableTrack: TextTrack | null = null;
        if (tracks) {
          // 不要在遍历 TextTrackList 时删除轨道；只记录复用项并清空其它重复项
          const existingTracks: TextTrack[] = [];
          for (let i = 0; i < tracks.length; i++) {
            const t = tracks[i];
            if (t && t.label === '外挂字幕') existingTracks.push(t);
          }
          for (const t of existingTracks) {
            if (!reusableTrack) {
              reusableTrack = t;
            } else {
              // 历史遗留的重复轨道无法通过公开 API 删除，禁用并清空避免叠加显示
              clearTrackCues(t);
            }
          }
        }

        if (!subtitles || subtitles.length === 0) {
          if (reusableTrack) clearTrackCues(reusableTrack);
          return cleanup;
        }

        if (!reusableTrack) {
          if (!p.addTextTrack) return cleanup;
          reusableTrack = p.addTextTrack('subtitles', '外挂字幕', 'zh') ?? null;
          if (!reusableTrack) return cleanup;
        }

        const extTrack: TextTrack = reusableTrack;
        clearTrackCues(extTrack);
        extTrack.mode = 'showing';

        console.log('【VideoPlayer】添加外挂字幕, 共', subtitles.length, '条');
        subtitles.forEach((cueObj, idx) => {
          try {
            const { start, end, text, position } = cueObj;
            if (
              typeof start !== 'number' ||
              typeof end !== 'number' ||
              !isFinite(start) ||
              !isFinite(end) ||
              end <= start ||
              typeof text !== 'string'
            ) {
              console.warn(`跳过第${idx}条无效字幕:`, cueObj);
              return;
            }

            const VTTCueCtor = (window as unknown as { VTTCue: typeof VTTCue }).VTTCue;
            const cue = new VTTCueCtor(start, end, text);
            if (position === 'top') cue.line = 0;
            if (position === 'middle') {
              cue.snapToLines = false;
              cue.line = 50;
              cue.lineAlign = 'center';
            }
            extTrack.addCue(cue);
          } catch (e) {
            console.error(`添加第${idx}条字幕失败:`, e);
          }
        });

        const handleCueChange = (): void => {
          try {
            const active = extTrack.activeCues;
            if (active?.length && onSubtitleSelectRef.current) {
              const cue = active[0] as VTTCue;
              onSubtitleSelectRef.current(cue.text, cue.startTime);
            }
          } catch (e) {
            console.warn('处理cuechange事件时出错:', e);
          }
        };
        extTrack.addEventListener('cuechange', handleCueChange);
        subtitleTrackRef.current = extTrack;
        subtitleCueHandlerRef.current = handleCueChange;
      } catch (e) {
        console.error('字幕处理过程中出错:', e);
      }
      return cleanup;
    }, [subtitles, playerRef, playerInitializedRef, playerReadyVersion]);

    useEffect(() => {
      const track = subtitleTrackRef.current;
      if (!track) return;
      try {
        if (hideSubtitles) {
          if (previousTrackModeRef.current === null) previousTrackModeRef.current = track.mode;
          track.mode = 'hidden';
        } else if (previousTrackModeRef.current !== null) {
          track.mode = previousTrackModeRef.current;
          previousTrackModeRef.current = null;
        }
      } catch (error) {
        console.warn('切换直播字幕显示状态失败:', error);
      }
    }, [hideSubtitles, subtitles, playerReadyVersion]);

    return (
      <div
        className="video-container"
        style={{
          width: '100%',
          height: '100%',
          minHeight: '300px',
          backgroundColor: '#000',
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center'
        }}
      >
        {isConverting && (
          <div
            style={{
              position: 'absolute',
              top: '50%',
              left: '50%',
              transform: 'translate(-50%, -50%)',
              color: '#fff',
              textAlign: 'center',
              zIndex: 1000
            }}
          >
            <div>正在转换视频格式...</div>
          </div>
        )}

        {/* React只管理这个空容器，Video.js管理其中的video元素 */}
        <div
          key={videoPath ?? 'no-video'}
          ref={containerRef}
          data-vjs-player
          style={{
            width: '100%',
            height: '100%',
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0
          }}
        />
      </div>
    );
  }
);

VideoPlayer.displayName = 'VideoPlayer';

export default VideoPlayer;
