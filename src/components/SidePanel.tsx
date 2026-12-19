import React from 'react';
import { useTimeStats } from '../contexts/AppContext';
import { Box } from '@mui/material';
import { ThemeProvider } from '@mui/material/styles';
import { learningTheme } from './LearningPanel';
import SidePanelHeader from './SidePanelHeader';
import SidePanelTabs from './SidePanelTabs';
import SidePanelContent from './SidePanelContent';
import useExplainFlow from '../hooks/useExplainFlow';
import useResizablePanel from '../hooks/useResizablePanel';
import type { SentenceStudy } from '../hooks/useSentenceStudy';

export interface SidePanelProps {
  hasExternalSubtitles: boolean;
  panelTab: number;
  onTabChange: (value: number) => void;
  sentenceStudy: SentenceStudy;
  onCaptureSentence: () => void;
}

/**
 * 侧边面板组件 —— 集成各个子容器组件
 */
const SidePanel = React.memo<SidePanelProps>(({ hasExternalSubtitles, panelTab, onTabChange, sentenceStudy, onCaptureSentence }) => {
  const { totalTime, sessionTime } = useTimeStats();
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
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        position: 'relative',
        height: '100%', flexShrink: 0
      }}
    >
      {/* 拖动条 */}
      <Box data-side-panel-resize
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
      />
      <SidePanelHeader
        explainLoading={explainLoading}
        hasExternalSubtitles={hasExternalSubtitles}
        isVideoLoaded={isVideoLoaded}
        ocrLoading={ocrLoading}
        ocrModalOpen={ocrModalOpen && panelTab === 0}
        ocrResult={ocrResult}
        onCloseModal={handleCloseModal}
        onExplain={(lang, text, startTime) => { onTabChange(0); void handleExplain(lang, text, startTime); }}
        onRecognize={(payload) => {
          if (typeof payload === 'string' || payload.status === 'loading') onTabChange(0);
          handleOCRRecognize(payload);
        }}
        timeStatsProps={timeStatsProps}
      />

      <SidePanelTabs panelTab={panelTab} onChange={(_event, value) => onTabChange(value)} />

      <SidePanelContent
        panelTab={panelTab}
        onTabChange={onTabChange}
        sentenceStudy={sentenceStudy}
        onCaptureSentence={onCaptureSentence}
        onBackToSubtitle={() => {
          cancelExplain();
          onTabChange(0);
        }}
      />
    </Box>
    </ThemeProvider>
  );
});

SidePanel.displayName = 'SidePanel';

export default SidePanel;
