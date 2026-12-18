import React, { useEffect } from 'react';
import type { CSSProperties } from 'react';
import { useVideo } from '../contexts/AppContext';
import { useListening } from '../contexts/ListeningContext';
import { useSubtitles } from '../contexts/SubtitleContext';

export interface ListeningControlBarProps {
  /** 由外部强制禁用整条控制栏（例如无视频/无播放器时） */
  disabled?: boolean;
}

const IDLE_HINT = 'A/B 设循环点 · S 单句 · D 每句暂停 · Esc 退出';

/** 把秒格式化成 `0:12.3` 形式（分钟:秒，保留一位小数） */
export const formatListeningTime = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00.0';
  const minutes = Math.floor(seconds / 60);
  const rest = seconds - minutes * 60;
  return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`;
};

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable=""], [contenteditable="true"]'));
};

const BAR_STYLE: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
  padding: '6px 10px',
  backgroundColor: '#141414',
  borderTop: '1px solid #2c2c2c',
  color: '#d9d9d9',
  fontSize: '12px',
  lineHeight: 1.2,
  flexShrink: 0
};

const BASE_BUTTON_STYLE: CSSProperties = {
  height: '28px',
  padding: '0 10px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: '4px',
  border: '1px solid #3a3a3a',
  backgroundColor: '#262626',
  color: '#e0e0e0',
  fontSize: '12px',
  lineHeight: 1,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  transition: 'background-color 120ms ease, border-color 120ms ease'
};

const ACTIVE_BUTTON_STYLE: CSSProperties = {
  backgroundColor: '#1976d2',
  borderColor: '#64b5f6',
  color: '#fff'
};

const DISABLED_BUTTON_STYLE: CSSProperties = {
  opacity: 0.4,
  cursor: 'not-allowed'
};

const STATUS_STYLE: CSSProperties = {
  marginLeft: 'auto',
  color: '#9e9e9e',
  fontSize: '11px',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis'
};

const buttonStyle = (active: boolean, disabled: boolean): CSSProperties => ({
  ...BASE_BUTTON_STYLE,
  ...(active && !disabled ? ACTIVE_BUTTON_STYLE : null),
  ...(disabled ? DISABLED_BUTTON_STYLE : null)
});

/**
 * 精听控制栏 —— 位于视频区域下方，提供 A/B 循环、单句循环、每句暂停与循环次数控制。
 * 快捷键：A / B / S / D / Esc，输入态下不拦截。
 */
const ListeningControlBar: React.FC<ListeningControlBarProps> = ({ disabled: disabledProp }) => {
  const { videoPath, isLoaded } = useVideo();
  const { subtitles } = useSubtitles();
  const {
    mode,
    aPoint,
    bPoint,
    autoPause,
    loopCount,
    loopsDone,
    setAPoint,
    setBPoint,
    toggleSentenceLoop,
    toggleAutoPause,
    cycleLoopCount,
    exitAll
  } = useListening();

  const isDisabled = disabledProp ?? (!videoPath || !isLoaded);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      if (isDisabled) return;

      switch (event.key) {
        case 'a':
        case 'A':
          setAPoint();
          break;
        case 'b':
        case 'B':
          setBPoint();
          break;
        case 's':
        case 'S':
          toggleSentenceLoop();
          break;
        case 'd':
        case 'D':
          toggleAutoPause();
          break;
        case 'Escape':
          exitAll();
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isDisabled, setAPoint, setBPoint, toggleSentenceLoop, toggleAutoPause, exitAll]);

  const loopProgress =
    loopCount === 0 ? `已循环 ${loopsDone}` : `已循环 ${loopsDone}/${loopCount}`;

  let statusText: string;
  if (mode === 'ab') {
    const aText = aPoint !== null ? formatListeningTime(aPoint) : '--';
    const bText = bPoint !== null ? `B ${formatListeningTime(bPoint)}` : 'B 待设置';
    statusText = `A ${aText} → ${bText} · ${loopProgress}`;
  } else if (mode === 'sentence') {
    statusText = `单句循环 · ${loopProgress}`;
  } else if (autoPause) {
    statusText = '每句暂停';
  } else {
    statusText = IDLE_HINT;
  }

  const hasSubtitles = subtitles.length > 0;
  const aButtonDisabled = isDisabled;
  const bButtonDisabled = isDisabled || aPoint === null;
  const bButtonDisabledReason = aPoint === null ? '请先设置 A 点' : '无视频时不可用';

  return (
    <div style={BAR_STYLE} role="toolbar" aria-label="精听控制">
      <button
        type="button"
        onClick={setAPoint}
        disabled={aButtonDisabled}
        title="设置/重设 A 点 (A)"
        aria-label={aPoint !== null ? `重设 A 点，当前 A ${formatListeningTime(aPoint)}` : '设置 A 点'}
        style={buttonStyle(false, aButtonDisabled)}
      >
        {aPoint !== null ? `A ${formatListeningTime(aPoint)}` : 'A 点'}
      </button>

      <button
        type="button"
        onClick={setBPoint}
        disabled={bButtonDisabled}
        title={bButtonDisabled ? bButtonDisabledReason : '设置 B 点 (B)'}
        aria-label={bPoint !== null ? `重设 B 点，当前 B ${formatListeningTime(bPoint)}` : '设置 B 点'}
        style={buttonStyle(false, bButtonDisabled)}
      >
        {bPoint !== null ? `B ${formatListeningTime(bPoint)}` : 'B 点'}
      </button>

      <span
        aria-hidden="true"
        style={{ width: '1px', height: '18px', backgroundColor: '#333', margin: '0 2px' }}
      />

      <button
        type="button"
        onClick={toggleSentenceLoop}
        disabled={isDisabled}
        aria-pressed={mode === 'sentence'}
        title={hasSubtitles ? '单句循环 (S)' : '单句循环 (S) · 暂无字幕'}
        style={buttonStyle(mode === 'sentence', isDisabled)}
      >
        ⟲ 单句
      </button>

      <button
        type="button"
        onClick={toggleAutoPause}
        disabled={isDisabled}
        aria-pressed={autoPause}
        title="每句自动暂停 (D)"
        style={buttonStyle(autoPause, isDisabled)}
      >
        ⏸ 每句暂停
      </button>

      <button
        type="button"
        onClick={cycleLoopCount}
        disabled={isDisabled}
        title="切换循环次数（∞ / x3 / x5）"
        style={buttonStyle(false, isDisabled)}
      >
        {loopCount === 0 ? '循环 ∞' : `循环 x${loopCount}`}
      </button>

      <span data-testid="listening-status" style={STATUS_STYLE} title={statusText}>
        {statusText}
      </span>
    </div>
  );
};

ListeningControlBar.displayName = 'ListeningControlBar';

export default ListeningControlBar;
