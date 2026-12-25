import React, { useCallback, useEffect, useRef, useState } from 'react';
import type Player from 'video.js/dist/types/player';
import VideoPlayer, { type PlayerReadyInfo } from '../components/VideoPlayer';
import VideoConversionProgress from '../components/VideoConversionProgress';
import RecentVideos from '../components/RecentVideos';
import { useVideo, useTimeStats as useContextTimeStats } from '../contexts/AppContext';
import { useSubtitles } from '../contexts/SubtitleContext';
import { findSubtitleAtTime } from '../utils/subtitleTiming';
import type { SubtitleTextSelection } from '../utils/subtitleLookup';
import { wordAtSubtitleOffset } from '../utils/subtitleWord';
import './interactiveSubtitles.css';

export interface VideoContainerProps {
  onPlayerReady?: (player: Player, info?: PlayerReadyInfo) => void;
  onSubtitleSelect?: (text: string, startTime: number) => void;
  onSubtitleTextSelect?: (selection: SubtitleTextSelection | null) => void;
  onSubtitlesChange?: (hasSubtitles: boolean) => void;
  onSelectVideo: () => void;
  dictationActive?: boolean;
  portrait?: boolean;
}

/**
 * 视频容器组件 —— 管理视频播放相关的状态和逻辑
 */
const VideoContainer = React.memo<VideoContainerProps>(({ onPlayerReady, onSubtitleSelect, onSubtitleTextSelect, onSubtitlesChange, onSelectVideo, dictationActive = false, portrait = false }) => {
  const {
    videoPath,
    videoRef,
    setDuration,
    setIsPlaying,
    setVideoLoaded,
    playerRef,
    setPlayer
  } = useVideo();

  const { registerMedia } = useContextTimeStats();
  const { subtitles } = useSubtitles();

  const currentVideoPathRef = useRef<string | null>(videoPath);
  currentVideoPathRef.current = videoPath;
  const videoAreaRef = useRef<HTMLDivElement | null>(null);
  const onSubtitleTextSelectRef = useRef(onSubtitleTextSelect);
  onSubtitleTextSelectRef.current = onSubtitleTextSelect;

  const [isConverting, setIsConverting] = useState<boolean>(false);

  const onSubtitlesChangeRef = useRef(onSubtitlesChange);
  onSubtitlesChangeRef.current = onSubtitlesChange;
  const hasSubtitles = subtitles.length > 0;

  useEffect(() => {
    onSubtitlesChangeRef.current?.(hasSubtitles);
  }, [subtitles, hasSubtitles]);

  useEffect(() => {
    onSubtitleTextSelectRef.current?.(null);
  }, [videoPath, subtitles]);

  useEffect(() => {
    if (!dictationActive) return;
    onSubtitleTextSelectRef.current?.(null);
    const player = playerRef.current;
    player?.pause();
    if (player?.isFullscreen()) player.exitFullscreen();
  }, [dictationActive, playerRef]);

  const handleSubtitleTextSelection = useCallback((event: React.MouseEvent<HTMLDivElement> | React.KeyboardEvent<HTMLDivElement>): void => {
    if (dictationActive || portrait) return;
    const selection = window.getSelection();
    const area = videoAreaRef.current;
    if (!area) return;
    let range: Range | null = null;
    let text = '';
    if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
      range = selection.getRangeAt(0);
      if (!area.contains(range.commonAncestorContainer)) return;
      text = selection.toString().trim();
    } else if ('clientX' in event && event.target instanceof Element) {
      const cueElement = event.target.closest('.vjs-text-track-cue');
      if (!cueElement || !area.contains(cueElement)) return;
      const caret = document.caretRangeFromPoint?.(event.clientX, event.clientY);
      if (!caret || caret.startContainer.nodeType !== Node.TEXT_NODE || !cueElement.contains(caret.startContainer)) return;
      const word = wordAtSubtitleOffset(caret.startContainer.textContent ?? '', caret.startOffset);
      if (!word) return;
      range = document.createRange();
      range.setStart(caret.startContainer, word.start);
      range.setEnd(caret.startContainer, word.end);
      text = word.text;
      const rect = range.getBoundingClientRect();
      // A caret can resolve to the nearest word even when clicking empty space.
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) return;
    }
    if (!text || !range) return;

    const playerTime = (playerRef.current as unknown as { currentTime?: () => number } | null)?.currentTime?.();
    const currentTime = typeof playerTime === 'number' && Number.isFinite(playerTime)
      ? playerTime
      : videoRef.current?.currentTime ?? 0;
    const cue = findSubtitleAtTime(subtitles, currentTime);
    if (!cue) return;
    const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
    if (!normalize(cue.text).includes(normalize(text))) return;

    const rect = range.getBoundingClientRect();
    const player = playerRef.current;
    const resumePlayback = player ? !player.paused() : Boolean(videoRef.current && !videoRef.current.paused);
    player?.pause();
    // The lookup panel lives in the main window, so reveal it when querying in fullscreen.
    if (player?.isFullscreen()) player.exitFullscreen();
    onSubtitleTextSelectRef.current?.({
      text: text.slice(0, 1000),
      startTime: cue.start,
      x: rect.left,
      y: rect.bottom,
      resumePlayback
    });
  }, [dictationActive, portrait, playerRef, subtitles, videoRef]);

  const handleSubtitleSelect = useCallback(
    (text: string, startTime: number): void => {
      if (onSubtitleSelect) {
        onSubtitleSelect(text, startTime);
      }
    },
    [onSubtitleSelect]
  );

  const handlePlayerReady = useCallback(
    (player: Player, info?: PlayerReadyInfo): (() => void) | void => {
      if (!player) return;

      setVideoLoaded(false);
      setPlayer(player);
      const currentPath = currentVideoPathRef.current;
      const nativeVideo = player.el()?.querySelector('video') ?? videoRef.current;
      if (nativeVideo) videoRef.current = nativeVideo;
      const unregister = currentPath && nativeVideo
        ? registerMedia(nativeVideo, { mediaType: 'video', videoId: currentPath })
        : undefined;

      const p = player as unknown as {
        paused: () => boolean;
        duration: () => number;
      };

      const handlePlay = (): void => {
        setIsPlaying(true);
      };
      const handlePause = (): void => {
        setIsPlaying(false);
      };
      const handleEnded = (): void => {
        setIsPlaying(false);
      };
      const handleLoadedMetadata = (): void => {
        setDuration(p.duration());
        setVideoLoaded(true);
      };
      const handleErrorEvent = (): void => {
        setVideoLoaded(false);
        setIsPlaying(false);
      };

      player.on('play', handlePlay);
      player.on('pause', handlePause);
      player.on('ended', handleEnded);
      player.on('loadedmetadata', handleLoadedMetadata);
      player.on('error', handleErrorEvent);

      if (!p.paused()) {
        setIsPlaying(true);
      }

      if (onPlayerReady) {
        onPlayerReady(player, info);
      }

      return () => {
        unregister?.();
        player.off('play', handlePlay);
        player.off('pause', handlePause);
        player.off('ended', handleEnded);
        player.off('loadedmetadata', handleLoadedMetadata);
        player.off('error', handleErrorEvent);
        if (videoRef.current === nativeVideo) videoRef.current = null;
        setPlayer(null);
      };
    },
    [setIsPlaying, setDuration, setVideoLoaded, registerMedia, videoRef, onPlayerReady, setPlayer]
  );

  if (!videoPath) {
    return (
      <div
        data-live-desktop
        style={{
          flex: 1,
          height: '100%',
          minWidth: 0,
          backgroundColor: '#000',
          display: 'flex',
          flexDirection: 'column'
        }}
      >
        <div
          style={{
            flex: 1,
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            flexDirection: 'column',
            color: '#fff'
          }}
        >
          <strong>文件 → 打开视频</strong>
          <button
            onClick={onSelectVideo}
            style={{
              marginTop: '20px',
              padding: '10px 20px',
              backgroundColor: '#333',
              color: '#fff',
              border: 'none',
              borderRadius: '4px',
              cursor: 'pointer'
            }}
          >
            选择视频文件
          </button>
          {!portrait && <RecentVideos />}
        </div>
      </div>
    );
  }

  return (
    <div
      data-live-desktop
      style={{
        flex: 1,
        height: '100%',
        minWidth: 0,
        backgroundColor: '#000',
        display: 'flex',
        flexDirection: 'column'
      }}
    >
      <div
        ref={videoAreaRef}
        onMouseUp={handleSubtitleTextSelection}
        onKeyUp={handleSubtitleTextSelection}
        style={{ flex: 1, minHeight: 0, position: 'relative', backgroundColor: '#000' }}
      >
        <div style={{ position: 'absolute', inset: 0, visibility: dictationActive ? 'hidden' : 'visible' }} aria-hidden={dictationActive || undefined}>
        <VideoPlayer
          videoPath={videoPath}
          onSubtitleSelect={handleSubtitleSelect}
          onPlayerReady={handlePlayerReady}
          videoRef={videoRef}
          subtitles={subtitles}
          isConverting={isConverting}
          onConversionStateChange={setIsConverting}
          hideSubtitles={portrait}
        />

        {portrait ? (isConverting && <div role="status" style={{ position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', color: '#dcebed', background: '#101a1e' }}>视频准备中…</div>) : (
          <VideoConversionProgress isVisible={isConverting} videoPath={videoPath} />
        )}
        </div>
        {dictationActive && (
          <div role="status" style={{ position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', color: '#c8d9da', textAlign: 'center', background: '#152324' }}>
            <strong style={{ fontSize: 20 }}>正在进行盲听练习</strong>
            <span style={{ marginTop: 8, fontSize: 14 }}>使用右侧原声播放器完成听写</span>
          </div>
        )}

      </div>

    </div>
  );
});

VideoContainer.displayName = 'VideoContainer';

export default VideoContainer;
