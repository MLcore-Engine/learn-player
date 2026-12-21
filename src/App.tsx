import React, { useCallback, useState } from 'react';
import 'video.js/dist/video-js.css';
import { AppProviders, VideoProviders, AIProviders } from './providers';
import VideoContainer from './containers/VideoContainer';
import SidePanel from './components/SidePanel';
import ApiKeySettings from './components/ApiKeySettings';
import ErrorBoundary from './components/ErrorBoundary';
import { useApiKey } from './hooks/useApiKey';
import { useElectronIPC } from './hooks/useElectronIPC';
import { useSentenceStudy } from './hooks/useSentenceStudy';
import { useListeningShortcuts } from './hooks/useListeningShortcuts';
import { SENTENCE_TAB } from './components/SidePanelTabs';
import type { PlayerReadyInfo } from './components/VideoPlayer';
import type Player from 'video.js/dist/types/player';
import type { SubtitleTextSelection } from './utils/subtitleLookup';

/**
 * 应用主容器组件 —— 使用钩子处理全局功能，不包含任何业务逻辑
 */
const AppContent: React.FC = () => {
  const {
    apiKey,
    modelUrl,
    showInput: showApiKeyInput,
    status: storedApiKeyStatus,
    configSource,
    setApiKey,
    setModelUrl,
    setShowInput: setShowApiKeyInput,
    saveApiKey,
    fetchApiKey
  } = useApiKey();

  const { selectVideo } = useElectronIPC();

  const [hasExternalSubtitles, setHasExternalSubtitles] = useState<boolean>(false);
  const [subtitleSelection, setSubtitleSelection] = useState<SubtitleTextSelection | null>(null);
  const [dictationActive, setDictationActive] = useState(false);
  const [panelTab, setPanelTab] = useState(SENTENCE_TAB);
  const sentenceStudy = useSentenceStudy();
  const { capture } = sentenceStudy;
  const handleCaptureSentence = useCallback(() => {
    setPanelTab(SENTENCE_TAB);
    void capture();
  }, [capture]);
  useListeningShortcuts({
    onSelectVideo: selectVideo,
    onCaptureSentence: handleCaptureSentence,
    capturingSentence: Boolean(sentenceStudy.busy) || dictationActive,
    enabled: !showApiKeyInput
  });

  const handlePlayerReady = useCallback((_player: Player, info?: PlayerReadyInfo): void => {
    setSubtitleSelection(null);
    if (info && typeof info.hasExternalSubtitles === 'boolean') {
      setHasExternalSubtitles(info.hasExternalSubtitles);
    }
  }, []);

  const handleClearSubtitleSelection = useCallback((): void => {
    setSubtitleSelection(null);
  }, []);

  const apiKeyProps = {
    isVisible: showApiKeyInput,
    apiKey,
    modelUrl,
    storedApiKeyStatus,
    configSource,
    onApiKeyChange: setApiKey,
    onModelUrlChange: setModelUrl,
    onSave: saveApiKey,
    onRefresh: fetchApiKey,
    onCancel: () => {
      setApiKey('');
      setShowApiKeyInput(false);
    }
  };

  return (
    <>
      {/* API 密钥设置对话框 */}
      <ApiKeySettings {...apiKeyProps} />

      {/* 主应用布局 */}
      <div
        style={{
          display: 'flex',
          width: '100vw',
          height: '100vh',
          margin: 0,
          padding: 0,
          overflow: 'hidden'
        }}
      >
        <VideoContainer
          onPlayerReady={handlePlayerReady}
          onSubtitlesChange={setHasExternalSubtitles}
          onSubtitleTextSelect={setSubtitleSelection}
          dictationActive={dictationActive}
          onSelectVideo={selectVideo}
        />

        <AIProviders>
          <SidePanel hasExternalSubtitles={hasExternalSubtitles} panelTab={panelTab} onTabChange={setPanelTab}
            sentenceStudy={sentenceStudy} onCaptureSentence={handleCaptureSentence}
            subtitleSelection={subtitleSelection} onClearSubtitleSelection={handleClearSubtitleSelection}
            dictationActive={dictationActive} onDictationModeChange={setDictationActive} />
        </AIProviders>
      </div>
    </>
  );
};

/**
 * 应用根组件 —— 提供所有 Provider 上下文
 */
const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <AppProviders>
        <VideoProviders>
          <AppContent />
        </VideoProviders>
      </AppProviders>
    </ErrorBoundary>
  );
};

export default App;
