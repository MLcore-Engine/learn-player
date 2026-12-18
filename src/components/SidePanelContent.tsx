import React, { lazy, Suspense, useMemo, useState, type ErrorInfo, type ReactNode } from 'react';
import { Box, Button, CircularProgress, Typography } from '@mui/material';
import AIContainer from '../containers/AIContainer';

type TabProps = { onBackToSubtitle?: () => void };
type TabModule = { default: React.ComponentType<TabProps> };
type TabLoader = () => Promise<TabModule>;

const TAB_LOADERS: Record<number, TabLoader> = {
  1: () => import('./tabs/ReviewTab'),
  2: () => import('./tabs/StatsTab'),
  3: () => import('./tabs/PlanTab'),
  4: () => import('./tabs/SummaryTab'),
  5: () => import('./tabs/StoryTab')
};

export interface SidePanelContentProps {
  panelTab: number;
  onBackToSubtitle: () => void;
}

interface TabErrorBoundaryProps {
  children: ReactNode;
  onRetry: () => void;
}

interface TabErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

/** Keeps a failed lazy chunk from taking down the whole sidebar. */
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

interface LazyTabProps extends TabProps {
  tab: number;
  retryKey: number;
}

const LazyTab: React.FC<LazyTabProps> = ({ tab, retryKey, onBackToSubtitle }) => {
  const Component = useMemo(() => {
    void retryKey; // A new lazy instance forces a fresh import() after a failed chunk.
    const loader = TAB_LOADERS[tab];
    return loader ? lazy(loader) : null;
  }, [tab, retryKey]);

  if (!Component) return null;
  return <Component onBackToSubtitle={onBackToSubtitle} />;
};

// Tab 索引约定：0=解释, 1=复习, 2=统计, 3=计划, 4=总结, 5=故事
const SidePanelContent: React.FC<SidePanelContentProps> = ({ panelTab, onBackToSubtitle }) => {
  const [retryVersions, setRetryVersions] = useState<Record<number, number>>({});
  const retryVersion = retryVersions[panelTab] || 0;

  const handleRetry = (): void => {
    setRetryVersions(prev => ({ ...prev, [panelTab]: (prev[panelTab] || 0) + 1 }));
  };

  const renderTab = (): React.ReactNode => {
    switch (panelTab) {
      case 0:
        return <AIContainer onBackToSubtitles={onBackToSubtitle} />;
      case 1:
      case 2:
      case 3:
      case 4:
      case 5:
        return <LazyTab tab={panelTab} retryKey={retryVersion} onBackToSubtitle={onBackToSubtitle} />;
      default:
        return <AIContainer onBackToSubtitles={onBackToSubtitle} />;
    }
  };

  return (
    <Box
      sx={{
        flex: 1,
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: 'background.default'
      }}
    >
      <TabErrorBoundary key={`${panelTab}-${retryVersion}`} onRetry={handleRetry}>
        <Suspense
          fallback={
            <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', flex: 1 }}>
              <CircularProgress size={28} />
            </Box>
          }
        >
          {renderTab()}
        </Suspense>
      </TabErrorBoundary>
    </Box>
  );
};

export default SidePanelContent;
