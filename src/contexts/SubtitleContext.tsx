import React, { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useSubtitle, type SubtitleCue } from '../hooks/useSubtitle';

export interface SubtitleContextValue {
  subtitles: SubtitleCue[];
  loading: boolean;
  error: string | null;
  selectAndLoadSubtitle: () => Promise<boolean>;
  loadSubtitle: (subtitlePath: string) => void;
}

const SubtitleContext = createContext<SubtitleContextValue | undefined>(undefined);

/** Shares the single useSubtitle subscription between video and listening UI. */
export const SubtitleProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { subtitles, loading, error, selectAndLoadSubtitle, loadSubtitle } = useSubtitle();
  const contextValue = useMemo<SubtitleContextValue>(() => ({
    subtitles,
    loading,
    error,
    selectAndLoadSubtitle,
    loadSubtitle
  }), [error, loading, loadSubtitle, selectAndLoadSubtitle, subtitles]);

  return <SubtitleContext.Provider value={contextValue}>{children}</SubtitleContext.Provider>;
};

export const useSubtitles = (): SubtitleContextValue => {
  const context = useContext(SubtitleContext);
  if (!context) {
    throw new Error('useSubtitles must be used within a SubtitleProvider');
  }
  return context;
};
