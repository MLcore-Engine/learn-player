import React, { useEffect, useRef } from 'react';
import { Box, Button, CircularProgress } from '@mui/material';

export interface BubblePosition {
  x: number;
  y: number;
}

export interface ContextualBubbleProps {
  text: string;
  position: BubblePosition;
  onExplain: (text: string) => void;
  onExplainEn?: (text: string) => void;
  onPlaySegment?: ((startTime: number) => void) | null;
  startTime?: number | null;
  loading?: boolean;
  /** 本地 mdict 字典查询回调；传入后气泡显示「📖 字典」按钮 */
  onDictionaryLookup?: (text: string) => void;
  /** 字典查询进行中 */
  dictLoading?: boolean;
  dictionaryFeedback?: string;
  onSelectDictionary?: () => void;
  onClose: () => void;
}

/**
 * ContextualBubble - 选词后浮出的操作气泡
 */
const ContextualBubble: React.FC<ContextualBubbleProps> = ({
  text,
  position,
  onExplain,
  onExplainEn,
  onPlaySegment,
  startTime,
  loading = false,
  onDictionaryLookup,
  dictLoading = false,
  dictionaryFeedback,
  onSelectDictionary,
  onClose
}) => {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (ref.current && e.target instanceof Node && !ref.current.contains(e.target)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [onClose]);

  if (!text) return null;

  return (
    <Box
      ref={ref}
      sx={{
        position: 'fixed',
        left: Math.max(4, Math.min(position.x, window.innerWidth - 280)),
        top: Math.max(4, Math.min(position.y + 8, window.innerHeight - (dictionaryFeedback ? 310 : 120))),
        zIndex: 9999,
        backgroundColor: '#222',
        border: '1px solid #444',
        borderRadius: '8px',
        padding: '8px 12px',
        boxShadow: '0 4px 12px rgba(0,0,0,0.4)',
        minWidth: '200px',
        maxWidth: '280px',
        display: 'flex',
        flexDirection: 'column',
        gap: '6px'
      }}
    >
      {/* 选中的文本 */}
      <Box sx={{ fontSize: '12px', color: '#aaa', wordBreak: 'break-word', mb: 1 }}>
        "{text.length > 60 ? text.slice(0, 60) + '…' : text}"
      </Box>

      {dictionaryFeedback && (
        <Box role="status" sx={{ color: '#f3f7f6', fontSize: 12, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 185, overflowY: 'auto' }}>
          {dictionaryFeedback}
        </Box>
      )}
      {onSelectDictionary && <Button size="small" disabled={dictLoading} onClick={onSelectDictionary} sx={{ color: '#a5d6a7' }}>选择本地字典</Button>}

      {/* 操作按钮行 */}
      <Box sx={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
        <Button
          variant="contained"
          size="small"
          disabled={loading}
          onClick={() => onExplain(text)}
          sx={{ fontSize: '12px', py: 0.5, px: 1, backgroundColor: '#1976d2' }}
        >
          {loading ? <CircularProgress size={14} color="inherit" /> : '✦ 中文解释'}
        </Button>

        <Button
          variant="contained"
          size="small"
          disabled={loading}
          onClick={() => onExplainEn?.(text)}
          sx={{ fontSize: '12px', py: 0.5, px: 1, backgroundColor: '#0d47a1' }}
        >
          {loading ? <CircularProgress size={14} color="inherit" /> : '✦ 英文解释'}
        </Button>

        {onDictionaryLookup && (
          <Button
            variant="outlined"
            size="small"
            disabled={dictLoading || loading}
            onClick={() => onDictionaryLookup(text)}
            sx={{ fontSize: '12px', py: 0.5, px: 1, borderColor: '#66bb6a', color: '#a5d6a7' }}
          >
            {dictLoading ? <CircularProgress size={14} color="inherit" /> : '📖 字典'}
          </Button>
        )}

        {startTime != null && onPlaySegment && (
          <Button
            variant="outlined"
            size="small"
            disabled={loading}
            onClick={() => onPlaySegment(startTime)}
            sx={{ fontSize: '12px', py: 0.5, px: 1, borderColor: '#f57c00', color: '#ffb74d' }}
          >
            ▶ 播放
          </Button>
        )}
      </Box>

      {/* 关闭按钮 */}
      <Box
        sx={{
          position: 'absolute',
          top: '4px',
          right: '6px',
          cursor: 'pointer',
          color: '#666',
          fontSize: '14px',
          lineHeight: 1
        }}
        onClick={onClose}
      >
        ×
      </Box>
    </Box>
  );
};

export default ContextualBubble;
