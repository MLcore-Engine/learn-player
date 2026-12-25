import React from 'react';
import type { LiveFeature, LiveSnapshot } from '../../types/live';
import LiveFeaturePanel, { LiveExplanation } from './LiveFeaturePanel';
import { displayLiveText as cleanText } from '../../utils/liveSnapshot';
import { resolveCameraLayout, type LiveCameraLayout } from './liveProductPresentation';
import './LiveStage.css';

export interface LiveStageProps {
  active?: boolean;
  snapshot: LiveSnapshot;
  video: React.ReactNode;
  onWordSelect?: (word: string) => void;
  onExplainSentence?: () => void;
  onFeatureChange?: (feature: LiveFeature) => void;
  onOpenWorkspace?: (feature: LiveFeature) => void;
  onSeek?: (time: number) => void;
  onCaptureSentence?: () => void;
  onSaveSentence?: () => void;
  /** Optional host override; defaults to the existing reserveCamera setting. */
  cameraLayout?: LiveCameraLayout;
}

const WORD_PATTERN = /([A-Za-z]+(?:[’'-][A-Za-z]+)*)/g;

function safeSeconds(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function formatToday(seconds: number): string {
  const total = Math.round(safeSeconds(seconds));
  if (total < 60) return `${total} 秒`;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  return [hours ? `${hours} 小时` : '', minutes ? `${minutes} 分钟` : '', remainder ? `${remainder} 秒` : '']
    .filter(Boolean).join(' ');
}

function formatHours(seconds: number): string {
  const hours = safeSeconds(seconds) / 3600;
  if (hours > 0 && hours < 0.01) return '<0.01';
  if (hours >= 0.01 && hours < 10) return hours.toFixed(2).replace(/0$/, '').replace(/\.0$/, '');
  return hours.toFixed(hours >= 100 ? 0 : 1).replace(/\.0$/, '');
}

function EnglishSubtitle({ text, onWordSelect }: { text: string; onWordSelect?: (word: string) => void }) {
  if (!onWordSelect) return <>{text}</>;
  return <>{text.split(WORD_PATTERN).map((part, index) => (
    index % 2 === 1
      ? <button
          type="button"
          className="live-stage__word"
          aria-label={`查询单词 ${part}`}
          key={index}
          onClick={() => onWordSelect(part)}
        >{part}</button>
      : <React.Fragment key={index}>{part}</React.Fragment>
  ))}</>;
}

function CameraReserve({ layout = 'reserve' }: { layout?: Exclude<LiveCameraLayout, 'off'> }): React.ReactNode {
  return (
    <div className="live-stage__camera" data-layout={layout} role="img" aria-label="摄像头预留区，仅显示占位，不访问摄像头">
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <rect x="3" y="6" width="12" height="12" rx="3" />
        <path d="m15 10 5-3v10l-5-3z" />
      </svg>
      <span>画面预留</span>
    </div>
  );
}

const LiveStage: React.FC<LiveStageProps> = ({
  active = true,
  snapshot,
  video,
  onWordSelect,
  onExplainSentence,
  onFeatureChange,
  onOpenWorkspace,
  onSeek,
  onCaptureSentence,
  onSaveSentence,
  cameraLayout
}) => {
  const privateMode = active && (snapshot.hidden || snapshot.settings.privacy);
  const extrasHidden = !active || privateMode;
  const english = cleanText(snapshot.english);
  const translation = cleanText(snapshot.translation);
  const explanation = cleanText(snapshot.explanation);
  const hasCaption = Boolean(english || (snapshot.settings.showTranslation && translation));
  const hasExplanation = Boolean(explanation.trim() || snapshot.explaining);
  const resolvedCameraLayout = resolveCameraLayout(snapshot.settings.reserveCamera, cameraLayout, snapshot.settings.cameraLayout);

  return (
    <main
      className="live-stage"
      data-active={active ? 'true' : 'false'}
      data-private={privateMode ? 'true' : 'false'}
      aria-label={active ? 'LEP 竖屏学习直播' : '桌面视频'}
    >
      <section
        className="live-stage__frame"
        data-safe-margins={snapshot.settings.safeMargins ? 'true' : 'false'}
        data-has-explanation={hasExplanation ? 'true' : 'false'}
        data-camera-layout={resolvedCameraLayout}
      >
        <div
          className="live-stage__video"
          data-testid="live-video-slot"
          aria-hidden={privateMode || undefined}
          style={{ visibility: privateMode ? 'hidden' : undefined }}
        >
          {video}
          {resolvedCameraLayout === 'pip' && <CameraReserve layout="pip" />}
        </div>

        {active && <div className="live-stage__extras" hidden={extrasHidden}>
          <header className="live-stage__header">
            <span className="live-stage__brand">LEP</span>
            <span className="live-stage__tagline"><span>英语学习播放器</span> · <span>1000 小时英语学习</span></span>
          </header>

            <section
              className="live-stage__captions"
              aria-label="当前字幕，可滚动查看"
              aria-hidden={!hasCaption || undefined}
              tabIndex={hasCaption ? 0 : -1}
              data-scrollable="true"
            >
              {english && (
                <p className="live-stage__english" lang="en">
                  <EnglishSubtitle text={english} onWordSelect={onWordSelect} />
                </p>
              )}
              {snapshot.settings.showTranslation && translation && (
                <p className="live-stage__translation" lang="zh-CN">{translation}</p>
              )}
              {onExplainSentence && english && (
                <button
                  type="button"
                  className="live-stage__sentence-action"
                  aria-label={`解释整句：${english}`}
                  onClick={onExplainSentence}
                >解释整句</button>
              )}
            </section>

            {snapshot.showcase ? (
              <LiveFeaturePanel
                snapshot={snapshot}
                showcase={snapshot.showcase}
                onFeatureChange={onFeatureChange}
                onOpenWorkspace={onOpenWorkspace}
                onSeek={onSeek}
                onCaptureSentence={onCaptureSentence}
                onSaveSentence={onSaveSentence}
              />
            ) : (
              <section className="live-stage__explanation" aria-label="AI 解释" data-streaming={snapshot.explaining ? 'true' : 'false'}>
                <header className="live-stage__card-header">
                  <h2>AI 解释</h2>
                  {snapshot.selectedText && <span>{cleanText(snapshot.selectedText)}</span>}
                  {snapshot.explaining && <span role="status">正在解释…</span>}
                </header>
                <LiveExplanation snapshot={snapshot} host={Boolean(onWordSelect)} />
              </section>
            )}

          {snapshot.settings.showStats && (
            <footer className="live-stage__stats" aria-label="学习统计">
              <span>今日 <strong>{formatToday(snapshot.todaySeconds)}</strong></span>
              <span>学习 <strong>{snapshot.todayLearned === null ? '—' : Math.max(0, Math.round(snapshot.todayLearned))}</strong>{snapshot.todayLearned === null ? '' : ' 条'}</span>
              <span>累计 <strong>{formatHours(snapshot.totalSeconds)}</strong> 小时</span>
            </footer>
          )}

          {resolvedCameraLayout === 'reserve' && <CameraReserve layout="reserve" />}
        </div>}

        <div className="live-stage__privacy" hidden={!privateMode || !active} role="status">
          <span className="live-stage__privacy-mark" aria-hidden="true">Ⅱ</span>
          <p>隐私模式</p>
          <span>学习画面已暂停展示</span>
        </div>
      </section>
    </main>
  );
};

export default LiveStage;
