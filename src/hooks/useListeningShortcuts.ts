import { useCallback, useEffect } from 'react';
import { useVideo } from '../contexts/AppContext';
import { useListening } from '../contexts/ListeningContext';
import { useSubtitles } from '../contexts/SubtitleContext';
import { ipcClient } from '../services/ipcClient';
import type { MenuCommand } from '../types/ipc';

const shortcutCommands: Record<string, MenuCommand> = {
  a: 'setAPoint', b: 'setBPoint', s: 'captureSentence', d: 'toggleAutoPause', escape: 'exitListening'
};

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
    || target.isContentEditable
    || Boolean(target.closest('[contenteditable=""], [contenteditable="true"]'));
};

interface PlayerCommandOptions {
  onSelectVideo: () => Promise<unknown>;
  onCaptureSentence: () => void;
  capturingSentence: boolean;
  enabled: boolean;
}

/** Native menu commands and learning shortcuts use the same playback actions. */
export function useListeningShortcuts({ onSelectVideo, onCaptureSentence, capturingSentence, enabled }: PlayerCommandOptions): void {
  const { videoPath, isLoaded, playerRef, setVideoPath } = useVideo();
  const { selectAndLoadSubtitle } = useSubtitles();
  const { setAPoint, setBPoint, toggleAutoPause, exitAll } = useListening();

  const executeCommand = useCallback((command: MenuCommand): void => {
    if (!enabled) return;
    if (command === 'openVideo') {
      void onSelectVideo();
      return;
    }
    if (command === 'loadSubtitle') {
      void selectAndLoadSubtitle();
      return;
    }
    if (command === 'closeVideo') {
      if (videoPath) {
        playerRef.current?.pause();
        exitAll();
        setVideoPath(null);
      }
      return;
    }
    if (!videoPath || !isLoaded) return;
    const player = playerRef.current;
    switch (command) {
      case 'togglePlayback':
        if (player?.paused()) {
          player.play()?.catch(error => console.warn('播放失败:', error.message));
        } else player?.pause();
        break;
      case 'seekBackward':
      case 'seekForward': {
        if (!player) break;
        const time = player.currentTime();
        const duration = player.duration();
        if (typeof time !== 'number' || !Number.isFinite(time)) break;
        const target = Math.max(0, time + (command === 'seekForward' ? 5 : -5));
        player.currentTime(typeof duration === 'number' && Number.isFinite(duration) ? Math.min(duration, target) : target);
        break;
      }
      case 'captureSentence': if (!capturingSentence) onCaptureSentence(); break;
      case 'setAPoint': setAPoint(); break;
      case 'setBPoint': setBPoint(); break;
      case 'toggleAutoPause': toggleAutoPause(); break;
      case 'exitListening': exitAll(); break;
      default: break;
    }
  }, [enabled, onSelectVideo, selectAndLoadSubtitle, videoPath, isLoaded, playerRef, exitAll, setVideoPath, capturingSentence, onCaptureSentence, setAPoint, setBPoint, toggleAutoPause]);

  useEffect(() => {
    if (ipcClient.isAvailable()) {
      ipcClient.setMenuState({ hasVideo: Boolean(videoPath), isLoaded, settingsOpen: !enabled, capturing: capturingSentence });
    }
  }, [videoPath, isLoaded, enabled, capturingSentence]);

  useEffect(() => {
    if (!ipcClient.isAvailable()) return;
    return ipcClient.onMenuCommand(executeCommand);
  }, [executeCommand]);

  useEffect(() => {
    if (!enabled) return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!videoPath || !isLoaded || event.defaultPrevented || event.repeat) return;
      if (event.ctrlKey || event.metaKey || event.altKey || isEditableTarget(event.target)) return;
      const command = shortcutCommands[event.key.toLowerCase()];
      if (command) executeCommand(command);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enabled, videoPath, isLoaded, executeCommand]);
}
