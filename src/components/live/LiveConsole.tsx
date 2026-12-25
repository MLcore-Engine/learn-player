import React, { useId, useState } from 'react';
import type { LiveFeature } from '../../types/live';
import { PRODUCT_FEATURE_LABELS, type LiveCameraLayout } from './liveProductPresentation';
import './LiveConsole.css';

export type LiveConsoleFeature = Exclude<LiveFeature, 'overview'>;

const CONSOLE_FEATURES: Array<{ id: LiveConsoleFeature; hint: string }> = [
  { id: 'explain', hint: '单词、释义、例句与语境' },
  { id: 'transcript', hint: '连续滚动并高亮当前句' },
  { id: 'sentence', hint: '循环、进度与倍速状态' },
  { id: 'review', hint: '翻卡、评分与下次复习' },
  { id: 'stats', hint: '真实学习时长与词句数' },
  { id: 'plan', hint: '具体任务与今日打卡' },
  { id: 'summary', hint: '学习记录与双语故事' }
];

const CAMERA_LAYOUTS: Array<{ id: LiveCameraLayout; label: string; hint: string }> = [
  { id: 'off', label: '关闭', hint: '不显示摄像头区域' },
  { id: 'reserve', label: '独立预留区', hint: '固定在安全页脚，不遮挡内容' },
  { id: 'pip', label: '安全画中画', hint: '限制在视频画面内部，不覆盖字幕' }
];

export interface LiveConsoleProps {
  /** `overview` means automatic product tour; every other value is an explicit host selection. */
  feature: LiveFeature;
  onFeatureChange: (feature: LiveFeature) => void;
  cameraLayout: LiveCameraLayout;
  onCameraLayoutChange: (layout: LiveCameraLayout) => void;
  /** Optional current card while the automatic tour is running. */
  currentAutoFeature?: LiveConsoleFeature;
  /** Displayed cadence for the automatic tour; actual timing is owned by the stage. */
  tourSeconds?: number;
  disabled?: boolean;
  busy?: boolean;
  /** Optional bridge to the existing LiveControls options popover. */
  onOpenControls?: () => void;
  /** Capability-scoped OBS browser source controls. */
  browserOutputOpen?: boolean;
  browserOutputUrl?: string | null;
  onBrowserOutputChange?: (open: boolean) => void;
  title?: string;
}

export const LiveConsole: React.FC<LiveConsoleProps> = ({
  feature,
  onFeatureChange,
  cameraLayout,
  onCameraLayoutChange,
  currentAutoFeature,
  tourSeconds = 10,
  disabled = false,
  busy = false,
  onOpenControls,
  browserOutputOpen = false,
  browserOutputUrl = null,
  onBrowserOutputChange,
  title = '直播控制台'
}) => {
  const locked = disabled || busy;
  const copyBrowserUrl = async (): Promise<void> => {
    if (!browserOutputUrl) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(browserOutputUrl);
      } else {
        const field = document.createElement('textarea');
        field.value = browserOutputUrl;
        field.setAttribute('readonly', '');
        field.style.position = 'fixed';
        field.style.opacity = '0';
        document.body.appendChild(field);
        field.select();
        const copied = typeof document.execCommand === 'function' && document.execCommand('copy');
        field.remove();
        if (!copied) throw new Error('copy failed');
      }
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  };
  const auto = feature === 'overview';
  const cadence = Number.isFinite(tourSeconds) && tourSeconds >= 1 ? Math.round(tourSeconds) : 10;
  const statusId = useId();
  const activeAutoLabel = currentAutoFeature ? PRODUCT_FEATURE_LABELS[currentAutoFeature] : '';
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const activeManualLabel = PRODUCT_FEATURE_LABELS[feature];
  const status = auto
    ? `自动轮播中${activeAutoLabel ? ` · 当前展示 ${activeAutoLabel}` : ''} · 每 ${cadence} 秒切换`
    : `主播已锁定 · ${activeManualLabel}`;

  return <section className="live-console" aria-label={title} aria-busy={busy} data-mode={auto ? 'auto' : 'manual'}>
    <header className="live-console__header">
      <div>
        <span className="live-console__eyebrow">观众画面</span>
        <h2>{title}</h2>
      </div>
      {onOpenControls && <button
        type="button"
        className="live-console__more"
        disabled={locked}
        onClick={onOpenControls}
      >更多直播选项</button>}
    </header>

    <p className="live-console__status" id={statusId} role="status" aria-live="polite">
      {busy ? '正在切换…' : status}
    </p>

    <button
      type="button"
      className="live-console__auto"
      aria-pressed={auto}
      disabled={locked}
      onClick={() => onFeatureChange('overview')}
    >
      <span className="live-console__auto-dot" aria-hidden="true" />
      <span>{auto ? '自动轮播中' : '返回自动轮播'}</span>
      <small>{auto ? `每 ${cadence} 秒切换` : '恢复产品功能导览'}</small>
    </button>

    <div className="live-console__section">
      <div className="live-console__section-title">
        <span>手动选择展示功能</span>
        <small>选择后不会被 AI 生成自动覆盖</small>
      </div>
      <div className="live-console__feature-grid" role="group" aria-label="观众展示功能">
        {CONSOLE_FEATURES.map(item => <button
          type="button"
          key={item.id}
          className="live-console__feature"
          aria-pressed={!auto && feature === item.id}
          disabled={locked}
          onClick={() => onFeatureChange(item.id)}
        >
          <strong>{PRODUCT_FEATURE_LABELS[item.id]}</strong>
          <span>{item.hint}</span>
        </button>)}
      </div>
    </div>

    {onBrowserOutputChange && <div className="live-console__section" aria-label="OBS 浏览器源">
      <div className="live-console__section-title">
        <span>OBS 浏览器源</span>
        <small>仅监听本机 127.0.0.1</small>
      </div>
      <div className="live-console__source" data-open={browserOutputOpen ? 'true' : 'false'}>
        <div className="live-console__source-head">
          <span>{browserOutputOpen ? '浏览器源已启动' : '浏览器源未启动'}</span>
          <button
            type="button"
            className="live-console__source-toggle"
            disabled={locked}
            onClick={() => onBrowserOutputChange(!browserOutputOpen)}
          >{browserOutputOpen ? '停止浏览器源' : '启动浏览器源'}</button>
        </div>
        {browserOutputOpen && browserOutputUrl && <>
          <code title={browserOutputUrl}>{browserOutputUrl}</code>
          <div className="live-console__source-actions">
            <button type="button" disabled={locked} onClick={() => void copyBrowserUrl()}>复制 OBS 地址</button>
            <span aria-live="polite" data-copy-state={copyState}>
              {copyState === 'copied' ? '已复制，可粘贴到 OBS 浏览器源' : copyState === 'failed' ? '复制失败，请手动选择地址' : ''}
            </span>
          </div>
        </>}
      </div>
    </div>}

    <div className="live-console__section">
      <div className="live-console__section-title">
        <span>摄像头布局</span>
        <small>无摄像头访问，仅提供安全画面位置</small>
      </div>
      <div className="live-console__camera-grid" role="group" aria-label="摄像头布局">
        {CAMERA_LAYOUTS.map(layout => <button
          type="button"
          key={layout.id}
          className="live-console__camera-option"
          aria-pressed={cameraLayout === layout.id}
          title={layout.hint}
          disabled={locked}
          onClick={() => onCameraLayoutChange(layout.id)}
        >
          <strong>{layout.label}</strong>
          <span>{layout.hint}</span>
        </button>)}
      </div>
    </div>
  </section>;
};

export default LiveConsole;
