import React, { useCallback, useEffect, useRef, useState } from 'react';
import type Player from 'video.js/dist/types/player';
import VideoPlayer, { type PlayerReadyInfo } from '../components/VideoPlayer';
import VideoConversionProgress from '../components/VideoConversionProgress';
import RecentVideos from '../components/RecentVideos';
import { useVideo, useTimeStats as useContextTimeStats } from '../contexts/AppContext';
import { useSubtitles } from '../contexts/SubtitleContext';
import { findSubtitleAtTime } from '../utils/subtitleTiming';
import type { SubtitleCue } from '../hooks/useSubtitle';

export interface VideoContainerProps {
  onPlayerReady?: (player: Player, info?: PlayerReadyInfo) => void;
  onSubtitleSelect?: (text: string, startTime: number) => void;
  onSubtitlesChange?: (hasSubtitles: boolean) => void;
  onSelectVideo: () => void;
}

/**
 * 视频容器组件 —— 管理视频播放相关的状态和逻辑
 */
const VideoContainer = React.memo<VideoContainerProps>(({ onPlayerReady, onSubtitleSelect, onSubtitlesChange, onSelectVideo }) => {
  const {
    videoPath,
    videoRef,
    setDuration,
    setIsPlaying,
    setSubtitleText,
    setVideoLoaded,
    subtitleText,
    setPlayer
  } = useVideo();

  const { registerMedia } = useContextTimeStats();
  const { subtitles } = useSubtitles();

  const currentVideoPathRef = useRef<string | null>(videoPath);
  currentVideoPathRef.current = videoPath;
  const activeSubtitleRef = useRef<SubtitleCue | null>(null);

  const [isConverting, setIsConverting] = useState<boolean>(false);

  const onSubtitlesChangeRef = useRef(onSubtitlesChange);
  onSubtitlesChangeRef.current = onSubtitlesChange;
  const hasSubtitles = subtitles.length > 0;

  useEffect(() => {
    onSubtitlesChangeRef.current?.(hasSubtitles);
  }, [subtitles, hasSubtitles]);

  const handleTimeUpdate = useCallback(
    (currentTime: number): void => {
      const currentSubtitle = findSubtitleAtTime(subtitles, currentTime);
      if (currentSubtitle === activeSubtitleRef.current) return;
      activeSubtitleRef.current = currentSubtitle;
      // Only cue transitions update React, not every timeupdate tick.
      setSubtitleText(currentSubtitle?.text ?? '');
    },
    [subtitles, setSubtitleText]
  );

  useEffect(() => {
    activeSubtitleRef.current = null;
    setSubtitleText('');
  }, [videoPath, subtitles, setSubtitleText]);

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
        style={{
          flex: 1,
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
          <RecentVideos />
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        backgroundColor: '#000',
        display: 'flex',
        flexDirection: 'column'
      }}
    >
      <div style={{ flex: 1, minHeight: 0, position: 'relative', backgroundColor: '#000' }}>
        <VideoPlayer
          videoPath={videoPath}
          onTimeUpdate={handleTimeUpdate}
          onSubtitleSelect={handleSubtitleSelect}
          onPlayerReady={handlePlayerReady}
          videoRef={videoRef}
          subtitles={subtitles}
          isConverting={isConverting}
          onConversionStateChange={setIsConverting}
        />

        <VideoConversionProgress
          isVisible={isConverting}
          videoPath={videoPath}
        />

        {subtitleText && (
          <div
            style={{
              position: 'absolute',
              bottom: '60px',
              left: '50%',
              transform: 'translateX(-50%)',
              backgroundColor: 'rgba(0, 0, 0, 0.7)',
              color: '#fff',
              padding: '8px 16px',
              borderRadius: '4px',
              maxWidth: '80%',
              textAlign: 'center',
              zIndex: 1000
            }}
          >
            {subtitleText}
          </div>
        )}
      </div>

    </div>
  );
});

VideoContainer.displayName = 'VideoContainer';

export default VideoContainer;
