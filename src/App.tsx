import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import 'video.js/dist/video-js.css';
import { AppProviders, VideoProviders, AIProviders } from './providers';
import VideoContainer from './containers/VideoContainer';
import ApiKeySettings from './components/ApiKeySettings';
import LiveStage from './components/live/LiveStage';
import LiveControls from './components/live/LiveControls';
import LiveConsole from './components/live/LiveConsole';
import useLiveMode from './hooks/useLiveMode';
import useLiveSnapshot from './hooks/useLiveSnapshot';
import { useLiveShowcase } from './hooks/useLiveShowcase';
import { useSubtitles } from './contexts/SubtitleContext';
import { useListening } from './contexts/ListeningContext';
import { useAI, useVideo } from './contexts/AppContext';
import ErrorBoundary from './components/ErrorBoundary';
import { useApiKey } from './hooks/useApiKey';
import { useElectronIPC } from './hooks/useElectronIPC';
import { useSentenceStudy } from './hooks/useSentenceStudy';
import { useListeningShortcuts } from './hooks/useListeningShortcuts';
import { SENTENCE_TAB, TRANSCRIPT_TAB } from './components/SidePanelTabs';
import type { LiveFeature, LiveReviewCard, LiveStoryCard } from './types/live';
import type { PlayerReadyInfo } from './components/VideoPlayer';
import type Player from 'video.js/dist/types/player';
import type { SubtitleTextSelection } from './utils/subtitleLookup';
import type { SubtitleCue } from './hooks/useSubtitle';
import { createLiveCueLookup } from './utils/liveSubtitles';
import SidePanel, { type SidePanelHandle } from './components/SidePanel';

const FEATURE_TAB: Partial<Record<LiveFeature, number>> = {
  explain: 0, review: 1, stats: 2, plan: 3, summary: 4, transcript: TRANSCRIPT_TAB, sentence: SENTENCE_TAB
};
const TAB_FEATURE = Object.fromEntries(Object.entries(FEATURE_TAB).map(([feature, tab]) => [tab, feature])) as Record<number, LiveFeature>;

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
  const { state: liveState, available: liveAvailable, error: liveError, setMode, setSettings, setOutputOpen, setBrowserOutputOpen } = useLiveMode();
  const { rawSubtitles } = useSubtitles();
  const listening = useListening();
  const { jumpToTime, playerRef, videoRef, videoPath } = useVideo();
  const { loading: explaining } = useAI();
  const lookupLiveCue = useMemo(() => createLiveCueLookup(rawSubtitles), [rawSubtitles]);
  const sidePanelRef = useRef<SidePanelHandle | null>(null);
  const portrait = liveState.mode === 'portrait';

  const [hasExternalSubtitles, setHasExternalSubtitles] = useState<boolean>(false);
  const [subtitleSelection, setSubtitleSelection] = useState<SubtitleTextSelection | null>(null);
  const [dictationActive, setDictationActive] = useState(false);
  const [panelTab, setPanelTab] = useState(SENTENCE_TAB);
  const [liveFeature, setLiveFeature] = useState<LiveFeature>('overview');
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [reviewCard, setReviewCard] = useState<LiveReviewCard | null>(null);
  const [story, setStory] = useState<LiveStoryCard | null>(null);
  const [liveConsoleOpen, setLiveConsoleOpen] = useState(false);
  const previousVideoPathRef = useRef<string | null | undefined>(videoPath);
  const sentenceStudy = useSentenceStudy();
  const showcase = useLiveShowcase(
    (portrait || liveState.outputOpen || Boolean(liveState.browserOutputOpen)) && liveState.settings.showStats && !liveState.settings.privacy,
    liveFeature, sentenceStudy, explaining, reviewCard, story,
    { mode: listening.mode, loopCount: listening.loopCount, loopsDone: listening.loopsDone, autoPause: listening.autoPause }
  );
  const snapshot = useLiveSnapshot({
    settings: liveState.settings,
    outputOpen: liveState.outputOpen || Boolean(liveState.browserOutputOpen),
    portrait,
    dictationActive,
    showcase
  });
  const handlePanelTab = useCallback((tab: number) => {
    setPanelTab(tab);
    setLiveFeature(TAB_FEATURE[tab] || 'overview');
  }, []);
  const openWorkspace = useCallback((feature: LiveFeature) => {
    handlePanelTab(FEATURE_TAB[feature] ?? panelTab);
    setWorkspaceOpen(true);
  }, [handlePanelTab, panelTab]);
  useEffect(() => { if (!portrait) setWorkspaceOpen(false); }, [portrait]);
  useEffect(() => {
    if (!liveConsoleOpen) return undefined;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setLiveConsoleOpen(false);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [liveConsoleOpen]);

  // Video-specific overlays and live selections must not leak into the next
  // media file. Playback contexts reset their own ranges; this clears host UI
  // state that is not owned by a provider.
  useEffect(() => {
    if (previousVideoPathRef.current === videoPath) return;
    previousVideoPathRef.current = videoPath;
    setSubtitleSelection(null);
    setDictationActive(false);
    setReviewCard(null);
    setStory(null);
    setLiveFeature('overview');
    setWorkspaceOpen(false);
    setLiveConsoleOpen(false);
  }, [videoPath]);
  const { capture } = sentenceStudy;
  const handleCaptureSentence = useCallback(() => {
    handlePanelTab(SENTENCE_TAB);
    void capture();
  }, [capture, handlePanelTab]);
  // Credential UI is desktop-only. A native settings command exits portrait.
  useEffect(() => {
    if (portrait && showApiKeyInput) {
      void setMode('desktop');
    }
  }, [portrait, showApiKeyInput, setMode]);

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

  const getLiveCue = useCallback((): SubtitleCue | null => {
    // Resolve at the moment of the click; a transport sample may be old or
    // absent when the normal desktop player is in use.
    try {
      return lookupLiveCue(playerRef.current?.currentTime() ?? videoRef.current?.currentTime ?? 0);
    } catch { return lookupLiveCue(videoRef.current?.currentTime ?? 0); }
  }, [lookupLiveCue, playerRef, videoRef]);

  const handleLiveWord = useCallback((word: string): void => {
    setLiveFeature('explain');
    sidePanelRef.current?.lookupWord(word);
  }, []);
  const handleLiveSentence = useCallback((): void => {
    setLiveFeature('explain');
    sidePanelRef.current?.explainSentence();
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
      {!portrait && <ApiKeySettings {...apiKeyProps} />}

      {/* 主应用布局 */}
      <div
        style={{
          display: 'flex',
          position: 'relative',
          width: '100vw',
          height: '100vh',
          margin: 0,
          padding: 0,
          overflow: 'hidden'
        }}
      >
        <div data-live-stage style={{ position: 'relative', flex: 1, minWidth: 0, minHeight: 0 }}>
          <LiveStage active={portrait} snapshot={{ ...snapshot, settings: liveState.settings, hidden: snapshot.hidden || dictationActive, showcase: { ...(snapshot.showcase || showcase), feature: liveFeature } }} video={
            <VideoContainer
              onPlayerReady={handlePlayerReady}
              onSubtitlesChange={setHasExternalSubtitles}
              onSubtitleTextSelect={setSubtitleSelection}
              dictationActive={dictationActive}
              onSelectVideo={selectVideo}
              portrait={portrait}
            />
          } onWordSelect={handleLiveWord} onExplainSentence={handleLiveSentence}
            onFeatureChange={setLiveFeature} onOpenWorkspace={openWorkspace} onSeek={jumpToTime}
            onCaptureSentence={handleCaptureSentence} onSaveSentence={() => { void sentenceStudy.save(); }} />
          {liveAvailable && (
            <div style={{ position: 'absolute', right: 12, ...(portrait ? { bottom: 12 } : { top: 12 }), zIndex: 30 }}>
              <LiveControls state={liveState}
                onModeChange={(mode) => { void setMode(mode); }}
                onOutputChange={(open) => { void setOutputOpen(open); }}
                onSettingsChange={(partial) => { void setSettings(partial); }}
                onOpenConsole={() => setLiveConsoleOpen(true)} />
            </div>
          )}
          {portrait && (dictationActive || liveState.settings.privacy || snapshot.hidden) && <button type="button" className="live-controls__button" style={{ position: 'absolute', bottom: 12, left: 12, zIndex: 30 }}
            onClick={() => openWorkspace(liveFeature)}>学习工具</button>}
        </div>

        <SidePanel ref={sidePanelRef} hasExternalSubtitles={hasExternalSubtitles} panelTab={panelTab} onTabChange={handlePanelTab}
          sentenceStudy={sentenceStudy} onCaptureSentence={handleCaptureSentence}
          subtitleSelection={subtitleSelection} onClearSubtitleSelection={handleClearSubtitleSelection}
          dictationActive={dictationActive} onDictationModeChange={setDictationActive}
          hidden={portrait && !workspaceOpen} getLiveCue={getLiveCue} portraitWorkspace={portrait}
          onCloseWorkspace={() => setWorkspaceOpen(false)} onLiveReviewChange={setReviewCard} onLiveStoryChange={setStory} />
      </div>

      {liveConsoleOpen && liveAvailable && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="直播控制台"
          style={{
            position: 'fixed', inset: 0, zIndex: 120, display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: 16, background: 'rgba(3, 10, 12, 0.72)', backdropFilter: 'blur(5px)', overflow: 'auto'
          }}
          onMouseDown={(event) => { if (event.target === event.currentTarget) setLiveConsoleOpen(false); }}
        >
          <div style={{ display: 'grid', gap: 10, width: 'min(100%, 440px)', maxHeight: 'calc(100vh - 32px)', overflow: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                aria-label="关闭直播控制台"
                onClick={() => setLiveConsoleOpen(false)}
                style={{ padding: '7px 11px', border: '1px solid rgba(167,226,215,.24)', borderRadius: 999, background: '#122326', color: '#ccebe3', cursor: 'pointer' }}
              >关闭控制台</button>
            </div>
            <LiveConsole
              feature={liveFeature}
              onFeatureChange={setLiveFeature}
              cameraLayout={liveState.settings.cameraLayout}
              onCameraLayoutChange={(layout) => { void setSettings({ cameraLayout: layout }); }}
              browserOutputOpen={Boolean(liveState.browserOutputOpen)}
              browserOutputUrl={liveState.browserOutputUrl ?? null}
              onBrowserOutputChange={(open) => { void setBrowserOutputOpen(open); }}
            />
          </div>
        </div>
      )}

      {liveError && <div role="alert" style={{ position: 'fixed', left: 12, bottom: 12, padding: 8, color: '#fff', background: '#863d3d', zIndex: 100 }}>{liveError}</div>}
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
          <AIProviders>
            <AppContent />
          </AIProviders>
        </VideoProviders>
      </AppProviders>
    </ErrorBoundary>
  );
};

export default App;
