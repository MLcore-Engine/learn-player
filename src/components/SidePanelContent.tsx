import React, { useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { Box, Button, Typography } from '@mui/material';
import AIContainer from '../containers/AIContainer';
import SentenceTab from './tabs/SentenceTab';
import ReviewTab from './tabs/ReviewTab';
import StatsTab from './tabs/StatsTab';
import PlanTab from './tabs/PlanTab';
import SummaryTab from './tabs/SummaryTab';
import SubtitleTranscript from './SubtitleTranscript';
import { SENTENCE_TAB, TRANSCRIPT_TAB } from './SidePanelTabs';
import type { SentenceStudy } from '../hooks/useSentenceStudy';
import type { Language } from '../types/highlight';
import type { LiveReviewCard, LiveStoryCard } from '../types/live';

export interface SidePanelContentProps {
  panelTab: number;
  onTabChange: (value: number) => void;
  onBackToSubtitle: () => void;
  sentenceStudy: SentenceStudy;
  onCaptureSentence: () => void;
  onExplain?: (lang: Language, text: string, startTime?: number | null) => void;
  onDictationModeChange?: (active: boolean) => void;
  onLiveReviewChange?: (card: LiveReviewCard | null) => void;
  onLiveStoryChange?: (story: LiveStoryCard | null) => void;
}

interface TabErrorBoundaryProps {
  children: ReactNode;
  onRetry: () => void;
}

interface TabErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

/** Keeps a failed tab from taking down the whole sidebar. */
class TabErrorBoundary extends React.Component<TabErrorBoundaryProps, TabErrorBoundaryState> {
  state: TabErrorBoundaryState = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): TabErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error('侧边栏标签页加载失败:', error, errorInfo);
  }

  handleRetry = (): void => {
    this.setState({ hasError: false, error: null });
    this.props.onRetry();
  };

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <Box
          sx={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 1.5,
            p: 3,
            textAlign: 'center'
          }}
        >
          <Typography variant="subtitle1">标签页加载失败</Typography>
          <Typography variant="body2" color="text.secondary">
            {this.state.error?.message || '请稍后重试'}
          </Typography>
          <Button variant="outlined" size="small" onClick={this.handleRetry}>
            重试
          </Button>
        </Box>
      );
    }
    return this.props.children;
  }
}

// Tab 索引约定：0=解释, 1=复习, 2=统计, 3=计划, 4=总结, 5=文稿, 6=单句
const SidePanelContent: React.FC<SidePanelContentProps> = ({ panelTab, onTabChange, onBackToSubtitle, sentenceStudy, onCaptureSentence, onExplain, onDictationModeChange, onLiveReviewChange, onLiveStoryChange }) => {
  const [retryVersions, setRetryVersions] = useState<Record<number, number>>({});
  const summaryMountedRef = useRef(panelTab === 4);
  if (panelTab === 4) summaryMountedRef.current = true;
  const retryVersion = retryVersions[panelTab] || 0;

  const handleRetry = (tab: number = panelTab): void => {
    setRetryVersions(prev => ({ ...prev, [tab]: (prev[tab] || 0) + 1 }));
  };

  const renderTab = (): React.ReactNode => {
    switch (panelTab) {
      case SENTENCE_TAB:
        return <SentenceTab study={sentenceStudy} onCapture={onCaptureSentence} onDictationModeChange={onDictationModeChange} />;
      case 0:
        return <AIContainer onBackToSubtitles={onBackToSubtitle} />;
      case 1:
        return <ReviewTab onBackToSubtitle={onBackToSubtitle} onOpenStudy={() => onTabChange(SENTENCE_TAB)} onLiveCardChange={onLiveReviewChange} />;
      case 2:
        return <StatsTab onBackToSubtitle={onBackToSubtitle} onOpenReview={() => onTabChange(1)} />;
      case 3:
        return <PlanTab onBackToSubtitle={onBackToSubtitle} onOpenReview={() => onTabChange(1)} />;
      case TRANSCRIPT_TAB:
        return onExplain ? <SubtitleTranscript onExplain={onExplain} /> : null;
      default:
        return <AIContainer onBackToSubtitles={onBackToSubtitle} />;
    }
  };

  const summary = summaryMountedRef.current ? (
    <TabErrorBoundary key={`summary-${retryVersions[4] || 0}`} onRetry={() => handleRetry(4)}>
      <Box sx={{ flex: 1, minHeight: 0, display: panelTab === 4 ? 'flex' : 'none', flexDirection: 'column' }}>
        <SummaryTab active={panelTab === 4} onBackToSubtitle={onBackToSubtitle} onLiveStoryChange={onLiveStoryChange} />
      </Box>
    </TabErrorBoundary>
  ) : null;

  return (
    <Box
      sx={{
        flex: 1,
        minHeight: 0,
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: 'background.default'
      }}
    >
      {summary}
      {panelTab !== 4 && (
        <TabErrorBoundary key={`${panelTab}-${retryVersion}`} onRetry={() => handleRetry()}>
          {renderTab()}
        </TabErrorBoundary>
      )}
    </Box>
  );
};

export default SidePanelContent;
