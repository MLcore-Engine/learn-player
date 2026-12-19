import { useEffect } from 'react';
import { useVideo } from '../contexts/AppContext';
import { useListening } from '../contexts/ListeningContext';

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
    || target.isContentEditable
    || Boolean(target.closest('[contenteditable=""], [contenteditable="true"]'));
};

export function useListeningShortcuts(onCaptureSentence: () => void, capturingSentence: boolean): void {
  const { videoPath, isLoaded } = useVideo();
  const { setAPoint, setBPoint, toggleAutoPause, exitAll } = useListening();

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!videoPath || !isLoaded || event.defaultPrevented || event.repeat) return;
      if (event.ctrlKey || event.metaKey || event.altKey || isEditableTarget(event.target)) return;

      switch (event.key.toLowerCase()) {
        case 'a': setAPoint(); break;
        case 'b': setBPoint(); break;
        case 's': if (!capturingSentence) onCaptureSentence(); break;
        case 'd': toggleAutoPause(); break;
        case 'escape': exitAll(); break;
        default: break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [videoPath, isLoaded, capturingSentence, onCaptureSentence, setAPoint, setBPoint, toggleAutoPause, exitAll]);
}
