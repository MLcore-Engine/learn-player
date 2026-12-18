import React from 'react';
import { useVideo } from '../contexts/AppContext';
import { useTranscribe, type TranscribePhase } from '../hooks/useTranscribe';

export interface TranscribeButtonProps {
  className?: string;
}

const PHASE_LABELS: Record<TranscribePhase, string> = {
  idle: '',
  probe: '分析视频',
  extract: '提取音频',
  transcribe: '识别语音',
  merge: '合并字幕',
  done: '完成',
  error: '失败',
  canceled: '已取消'
};

const baseButtonStyle: React.CSSProperties = {
  padding: '8px 4px',
  borderRadius: 8,
  border: '1px solid #1976d2',
  background: '#fff',
  color: '#1976d2',
  fontWeight: 600,
  fontSize: 13,
  letterSpacing: 0.5,
  lineHeight: 1.2,
  minHeight: 35,
  boxShadow: '0 1px 4px rgba(25, 118, 210, 0.06)',
  transition: 'background 0.2s, color 0.2s',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  minWidth: 0
};

const hintStyle: React.CSSProperties = {
  fontSize: 11,
  lineHeight: 1.3,
  color: 'rgba(255,255,255,0.65)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap'
};

/**
 * 无字幕视频 AI 自动转写按钮：
 * - 空闲：点击开始转写
 * - 转写中：显示百分比 + 阶段文案，并提供取消
 * - 失败：显示错误与重试
 * - 完成：命中缓存时提示「已使用缓存」
 */
const TranscribeButton = React.memo<TranscribeButtonProps>(({ className }) => {
  const { videoPath } = useVideo();
  const { transcribing, phase, percent, message, error, lastResult, startTranscribe, cancelTranscribe } =
    useTranscribe();

  const noVideo = !videoPath;
  const phaseLabel = PHASE_LABELS[phase] || '';
  const disabled = noVideo || transcribing;

  return (
    <div
      className={className}
      style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 0 }}
    >
      <div style={{ display: 'flex', gap: 4, alignItems: 'stretch', minWidth: 0 }}>
        {transcribing ? (
          <>
            <button
              type="button"
              disabled
              aria-live="polite"
              title={message || phaseLabel}
              style={{
                ...baseButtonStyle,
                flex: 1,
                cursor: 'not-allowed',
                opacity: 0.85
              }}
            >
              {`${percent}% ${phaseLabel}`}
            </button>
            <button
              type="button"
              onClick={() => void cancelTranscribe()}
              style={{
                ...baseButtonStyle,
                flex: '0 0 auto',
                padding: '8px 6px',
                cursor: 'pointer'
              }}
            >
              取消
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => void startTranscribe()}
            disabled={disabled}
            title={noVideo ? '请先打开视频' : '使用 AI 自动生成字幕'}
            style={{
              ...baseButtonStyle,
              flex: 1,
              cursor: disabled ? 'not-allowed' : 'pointer',
              opacity: disabled ? 0.5 : 1
            }}
          >
            {error ? '重试' : 'AI 转写字幕'}
          </button>
        )}
      </div>

      {!transcribing && noVideo && !error && (
        <span style={hintStyle}>请先打开视频</span>
      )}
      {!transcribing && error && (
        <span role="alert" title={error} style={{ ...hintStyle, color: '#ff8a80' }}>
          {error}
        </span>
      )}
      {!transcribing && !error && lastResult?.cached && (
        <span style={{ ...hintStyle, color: '#81c784' }}>已使用缓存</span>
      )}
      {!transcribing && !error && lastResult && !lastResult.cached && (
        <span style={{ ...hintStyle, color: '#81c784' }}>
          {`已生成 ${lastResult.cueCount} 条字幕`}
        </span>
      )}
    </div>
  );
});

TranscribeButton.displayName = 'TranscribeButton';

export default TranscribeButton;
