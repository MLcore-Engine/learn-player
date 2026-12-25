import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useState } from 'react';
import { useTimeStats, useVideo } from '../contexts/AppContext';
import { Box, Button, Typography } from '@mui/material';
import { ThemeProvider } from '@mui/material/styles';
import { learningTheme } from './LearningPanel';
import SidePanelHeader from './SidePanelHeader';
import SidePanelTabs from './SidePanelTabs';
import SidePanelContent from './SidePanelContent';
import useExplainFlow from '../hooks/useExplainFlow';
import useResizablePanel from '../hooks/useResizablePanel';
import SubtitleLookupBubble from './SubtitleLookupBubble';
import type { SubtitleOCRResultPayload } from './SubtitleOCR';
import type { SentenceStudy } from '../hooks/useSentenceStudy';
import type { Language } from '../types/highlight';
import type { SubtitleTextSelection } from '../utils/subtitleLookup';
import type { SubtitleCue } from '../hooks/useSubtitle';
import { splitBilingualCue } from '../utils/liveSubtitles';
import type { LiveReviewCard, LiveStoryCard } from '../types/live';

export interface SidePanelProps {
  hasExternalSubtitles: boolean;
  panelTab: number;
  onTabChange: (value: number) => void;
  sentenceStudy: SentenceStudy;
  onCaptureSentence: () => void;
  subtitleSelection?: SubtitleTextSelection | null;
  onClearSubtitleSelection?: () => void;
  dictationActive?: boolean;
  onDictationModeChange?: (active: boolean) => void;
  /** Hidden in portrait without unmounting, so AI/useExplainFlow state survives. */
  hidden?: boolean;
  getLiveCue?: () => SubtitleCue | null;
  portraitWorkspace?: boolean;
  onCloseWorkspace?: () => void;
  onLiveReviewChange?: (card: LiveReviewCard | null) => void;
  onLiveStoryChange?: (story: LiveStoryCard | null) => void;
}

export interface SidePanelHandle {
  lookupWord: (word: string) => void;
  explainSentence: () => void;
}

/**
 * 侧边面板组件 —— 集成各个子容器组件
 */
const SidePanel = React.memo(forwardRef<SidePanelHandle, SidePanelProps>(({ hasExternalSubtitles, panelTab, onTabChange, sentenceStudy, onCaptureSentence, subtitleSelection, onClearSubtitleSelection, dictationActive, onDictationModeChange, hidden = false, getLiveCue, portraitWorkspace = false, onCloseWorkspace, onLiveReviewChange, onLiveStoryChange }, ref) => {
  const { totalTime, sessionTime } = useTimeStats();
  const { playerRef, videoRef, videoPath } = useVideo();
  const { width, isDragging, handleDragStart } = useResizablePanel();
  const {
    explainLoading,
    handleCloseModal,
    handleExplain,
    handleOCRRecognize,
    cancelExplain,
    isVideoLoaded,
    ocrLoading,
    ocrModalOpen,
    ocrResult
  } = useExplainFlow({ hasExternalSubtitles });
  const [recognitionStartTime, setRecognitionStartTime] = useState<number | null>(null);

  useEffect(() => {
    setRecognitionStartTime(null);
    handleCloseModal();
  }, [videoPath, handleCloseModal]);

  const handleRecognize = useCallback((payload: string | SubtitleOCRResultPayload): void => {
    if (typeof payload === 'string') {
      setRecognitionStartTime(null);
      handleOCRRecognize(payload);
      return;
    }
    if (payload.status === 'loading' || payload.status === 'error') {
      setRecognitionStartTime(null);
      handleOCRRecognize(payload);
      return;
    }
    setRecognitionStartTime(
      typeof payload.startTime === 'number' && Number.isFinite(payload.startTime) ? payload.startTime : null
    );
    // Recognition already resolved the text. Bypass the hook's TextTrack
    // fallback so a stale native track cannot replace the extracted cue/frame.
    handleOCRRecognize(payload.text ?? '');
  }, [handleOCRRecognize]);

  const handleCloseRecognition = useCallback((): void => {
    setRecognitionStartTime(null);
    handleCloseModal();
  }, [handleCloseModal]);

  const handleLookup = useCallback((lang: Language, text: string, startTime?: number | null): void => {
    const effectiveStartTime = startTime ?? recognitionStartTime;
    try { playerRef.current?.pause(); } catch (error) { console.warn('查询前暂停播放器失败:', error); }
    try { videoRef.current?.pause(); } catch (error) { console.warn('查询前暂停视频元素失败:', error); }
    onClearSubtitleSelection?.();
    onTabChange(0);
    // A deliberate new lookup supersedes any stream still in flight.
    cancelExplain();
    void handleExplain(lang, text, effectiveStartTime);
  }, [cancelExplain, handleExplain, onClearSubtitleSelection, onTabChange, playerRef, recognitionStartTime, videoRef]);

  useImperativeHandle(ref, () => ({
    lookupWord: (word: string): void => {
      const text = word.trim();
      if (!text) return;
      handleLookup('zh', text, getLiveCue?.()?.start);
    },
    explainSentence: (): void => {
      const cue = getLiveCue?.();
      const text = splitBilingualCue(cue ?? null).english;
      if (cue && text) handleLookup('zh', text, cue.start);
    }
  }), [getLiveCue, handleLookup]);

  const timeStatsProps = {
    totalTime,
    sessionTime
  };

  return (
    <ThemeProvider theme={learningTheme}>
    <Box data-side-panel
      sx={{
        width,
        borderLeft: '1px solid #444',
        backgroundColor: 'background.default',
        display: hidden ? 'none' : 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        position: 'relative',
        height: '100%', flexShrink: 0,
        ...(portraitWorkspace ? { position: 'absolute', top: 'min(28%, 220px)', bottom: 56, left: 8, right: 8, width: 'auto', height: 'auto', zIndex: 35, border: '1px solid #81a5a0', borderRadius: 2, boxShadow: 8 } : {})
      }}
    >
      {/* 拖动条 */}
      {portraitWorkspace && <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', px: 1.25, py: 0.5, bgcolor: 'background.paper', borderBottom: '1px solid', borderColor: 'divider' }}>
        <Typography color="primary.dark" fontWeight={700} variant="body2">学习工具</Typography>
        <Button size="small" onClick={onCloseWorkspace}>返回直播画面</Button>
      </Box>}
      {!portraitWorkspace && <Box data-side-panel-resize
        sx={{
          position: 'absolute',
          left: 0,
          top: 0,
          bottom: 0,
          width: '5px', zIndex: 5,
          cursor: 'col-resize',
          backgroundColor: isDragging ? '#666' : 'transparent',
          transition: 'background-color 0.2s',
          '&:hover': {
            backgroundColor: '#666'
          }
        }}
        onMouseDown={handleDragStart}
      />}
      <SidePanelHeader
        explainLoading={explainLoading}
        hasExternalSubtitles={hasExternalSubtitles}
        isVideoLoaded={isVideoLoaded}
        ocrLoading={ocrLoading}
        ocrModalOpen={ocrModalOpen && panelTab === 0 && !hidden}
        ocrResult={ocrResult}
        recognitionStartTime={recognitionStartTime}
        dictationActive={dictationActive}
        onCloseModal={handleCloseRecognition}
        onExplain={handleLookup}
        onRecognize={(payload) => {
          if (typeof payload === 'string' || payload.status === 'loading' || payload.status === 'success' || payload.status === 'error') onTabChange(0);
          handleRecognize(payload);
        }}
        timeStatsProps={timeStatsProps}
      />

      <SidePanelTabs panelTab={panelTab} onChange={(_event, value) => onTabChange(value)} />

      <SidePanelContent
        panelTab={panelTab}
        onTabChange={onTabChange}
        sentenceStudy={sentenceStudy}
        onCaptureSentence={onCaptureSentence}
        onDictationModeChange={onDictationModeChange}
        onLiveReviewChange={onLiveReviewChange}
        onLiveStoryChange={onLiveStoryChange}
        onExplain={handleLookup}
        onBackToSubtitle={() => {
          cancelExplain();
          onTabChange(0);
        }}
      />

      {!hidden && !dictationActive && subtitleSelection && (
        <SubtitleLookupBubble
          key={`${subtitleSelection.startTime}:${subtitleSelection.text}`}
          text={subtitleSelection.text}
          position={{ x: subtitleSelection.x, y: subtitleSelection.y }}
          startTime={subtitleSelection.startTime}
          loading={explainLoading}
          onExplain={(text) => handleLookup('zh', text, subtitleSelection.startTime)}
          onExplainEn={(text) => handleLookup('en', text, subtitleSelection.startTime)}
          onClose={() => {
            onClearSubtitleSelection?.();
            if (subtitleSelection.resumePlayback) void playerRef.current?.play()?.catch(() => {});
          }}
        />
      )}
    </Box>
    </ThemeProvider>
  );
}));

SidePanel.displayName = 'SidePanel';

export default SidePanel;
