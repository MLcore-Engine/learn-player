import React, { useEffect, useId, useRef, useState } from 'react';
import type { LiveMode, LiveSettings, LiveState } from '../../types/live';
import './LiveControls.css';

export interface LiveControlsProps {
  state: LiveState;
  busy?: boolean;
  onModeChange: (mode: LiveMode) => void;
  onOutputChange: (open: boolean) => void;
  onSettingsChange: (settings: Partial<LiveSettings>) => void;
  onOpenConsole?: () => void;
}

interface SettingRowProps {
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}

function SettingRow({ label, description, checked, disabled, onChange }: SettingRowProps): React.ReactNode {
  return (
    <button
      type="button"
      className="live-controls__setting"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="live-controls__setting-copy">
        <span className="live-controls__setting-label">{label}</span>
        <span className="live-controls__setting-description">{description}</span>
      </span>
      <span className="live-controls__switch" aria-hidden="true"><span /></span>
    </button>
  );
}

const LiveControls: React.FC<LiveControlsProps> = ({
  state,
  busy = false,
  onModeChange,
  onOutputChange,
  onSettingsChange,
  onOpenConsole
}) => {
  const [optionsOpen, setOptionsOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLElement | null>(null);
  const popoverId = useId();
  const portrait = state.mode === 'portrait';
  const hasOutput = state.outputOpen || Boolean(state.browserOutputOpen);
  const optionsAvailable = portrait || hasOutput;
  const optionsLabel = portrait ? '竖屏直播选项' : '直播输出选项';

  useEffect(() => {
    if (!optionsAvailable) setOptionsOpen(false);
  }, [optionsAvailable]);

  useEffect(() => {
    if (!optionsOpen) return;
    popoverRef.current?.querySelector<HTMLButtonElement>('[role="switch"]')?.focus();
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOptionsOpen(false);
        triggerRef.current?.focus();
      }
    };
    const handlePointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOptionsOpen(false);
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [optionsOpen]);

  const toggleOption = (key: Exclude<keyof LiveSettings, 'cameraLayout'>, checked: boolean): void => {
    onSettingsChange({ [key]: checked });
  };

  return (
    <div className="live-controls" data-portrait={portrait} ref={rootRef} aria-label="直播控制" aria-busy={busy}>
      {!portrait && (
        <button
          type="button"
          className="live-controls__button live-controls__button--primary"
          aria-label="切换到竖屏直播"
          disabled={busy}
          onClick={() => onModeChange('portrait')}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <rect x="7" y="3" width="10" height="18" rx="2" />
            <path d="M11 18h2" />
          </svg>
          <span>竖屏直播</span>
        </button>
      )}
      {onOpenConsole && (
        <button
          type="button"
          className="live-controls__button"
          aria-label="打开直播控制台"
          disabled={busy}
          onClick={onOpenConsole}
        >
          <span>直播控制台</span>
        </button>
      )}
      {optionsAvailable && (
        <button
          type="button"
          className="live-controls__button live-controls__options-trigger"
          ref={triggerRef}
          aria-label={optionsLabel}
          aria-expanded={optionsOpen}
          aria-controls={optionsOpen ? popoverId : undefined}
          disabled={busy}
          onClick={() => setOptionsOpen((open) => !open)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
            <circle cx="16" cy="7" r="2" />
            <circle cx="8" cy="17" r="2" />
          </svg>
          <span>选项</span>
        </button>
      )}

      <button
        type="button"
        className="live-controls__button live-controls__output"
        aria-label={state.outputOpen ? '关闭直播输出' : '打开直播输出'}
        aria-pressed={state.outputOpen}
        disabled={busy}
        onClick={() => onOutputChange(!state.outputOpen)}
      >
        <span className="live-controls__output-dot" aria-hidden="true" />
        <span>{state.outputOpen ? '关闭输出' : '直播输出'}</span>
      </button>

      {state.browserOutputOpen && <span className="live-controls__obs" title="浏览器源已启动；OBS 推流状态请在 OBS 中查看">OBS 源已启用</span>}
      {busy && <span className="live-controls__busy" role="status">正在切换…</span>}

      {optionsAvailable && optionsOpen && (
        <section className="live-controls__popover" id={popoverId} ref={popoverRef} role="dialog" aria-label={optionsLabel}>
          {portrait && <button
            type="button"
            className="live-controls__return"
            aria-label="返回桌面"
            disabled={busy}
            onClick={() => {
              setOptionsOpen(false);
              onModeChange('desktop');
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M9 7 4 12l5 5M4 12h10a5 5 0 0 1 5 5v1" />
            </svg>
            返回桌面
          </button>}

          <div className="live-controls__settings" role="group" aria-label="竖屏显示设置">
            <SettingRow
              label="安全边距"
              description="避让顶部、底部和右侧平台控件"
              checked={state.settings.safeMargins}
              disabled={busy}
              onChange={(checked) => toggleOption('safeMargins', checked)}
            />
            <SettingRow
              label="显示翻译"
              description="在英文字幕下显示中文翻译"
              checked={state.settings.showTranslation}
              disabled={busy}
              onChange={(checked) => toggleOption('showTranslation', checked)}
            />
            <SettingRow
              label="显示统计"
              description="展示今日学习与累计时长"
              checked={state.settings.showStats}
              disabled={busy}
              onChange={(checked) => toggleOption('showStats', checked)}
            />
            <SettingRow
              label="预留摄像头位置"
              description="仅保留占位，不访问摄像头"
              checked={state.settings.reserveCamera}
              disabled={busy}
              onChange={(checked) => toggleOption('reserveCamera', checked)}
            />
            <SettingRow
              label="隐私模式"
              description="暂停展示视频、字幕和 AI 内容"
              checked={state.settings.privacy}
              disabled={busy}
              onChange={(checked) => toggleOption('privacy', checked)}
            />
          </div>
        </section>
      )}
    </div>
  );
};

export default LiveControls;
