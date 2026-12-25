import React, { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useSubtitle, type SubtitleCue } from '../hooks/useSubtitle';
import type { SubtitleLanguageMode } from '../utils/subtitleLanguage';

export interface SubtitleContextValue {
  subtitles: SubtitleCue[];
  rawSubtitles: SubtitleCue[];
  loading: boolean;
  error: string | null;
  selectAndLoadSubtitle: () => Promise<boolean>;
  loadSubtitle: (subtitlePath: string) => void;
  languageMode: SubtitleLanguageMode;
  setLanguageMode: (mode: SubtitleLanguageMode) => void;
}

const SubtitleContext = createContext<SubtitleContextValue | undefined>(undefined);

/** Shares the single useSubtitle subscription between video and listening UI. */
export const SubtitleProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { subtitles, rawSubtitles, loading, error, selectAndLoadSubtitle, loadSubtitle, languageMode, setLanguageMode } = useSubtitle();
  const contextValue = useMemo<SubtitleContextValue>(() => ({
    subtitles,
    rawSubtitles,
    loading,
    error,
    selectAndLoadSubtitle,
    loadSubtitle,
    languageMode,
    setLanguageMode
  }), [error, loading, loadSubtitle, selectAndLoadSubtitle, subtitles, rawSubtitles, languageMode, setLanguageMode]);

  return <SubtitleContext.Provider value={contextValue}>{children}</SubtitleContext.Provider>;
};

export const useSubtitles = (): SubtitleContextValue => {
  const context = useContext(SubtitleContext);
  if (!context) {
    throw new Error('useSubtitles must be used within a SubtitleProvider');
  }
  return context;
};
