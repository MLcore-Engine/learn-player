import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Alert, Box, Button, Typography, Card, CardContent, CircularProgress, Stack, TextField } from '@mui/material';
import { Headphones, Repeat, ArrowForward, TranslateOutlined } from '@mui/icons-material';
import { useVideo, useTimeStats } from '../contexts/AppContext';
import { useListening } from '../contexts/ListeningContext';
import { ipcClient } from '../services/ipcClient';
import type { Highlight, ReviewQuality } from '../types/highlight';
import type { LiveReviewCard } from '../types/live';

export interface HighlightCardProps {
  highlight: Highlight;
  onReviewed?: (quality: ReviewQuality) => void;
  disabled?: boolean;
  onLiveCardChange?: (card: LiveReviewCard | null) => void;
}

const getSourceRange = (highlight: Highlight) => {
  const { start_time: start, end_time: end } = highlight;
  if (typeof start !== 'number' || !Number.isFinite(start) || start < 0) return null;
  if (typeof end === 'number' && Number.isFinite(end) && end > start) {
    return { start, end: Math.min(end, start + 60), completeSentence: true };
  }
  // Historical word highlights often retain a position only.
  return { start: Math.max(0, start - 2), end: start + 2 };
};

const isSentenceText = (text: string): boolean => {
  const words = text.trim().split(/\s+/);
  return words.length >= 5 || (words.length >= 2 && /[.!?。！？][”’"')\]]*$/.test(text.trim()));
};

const errorMessage = (error: unknown, fallback: string): string =>
  (error as { message?: string } | null)?.message || fallback;

/** Saved audio cards hide the answer until the learner reveals it. */
const HighlightCard: React.FC<HighlightCardProps> = ({ highlight, onReviewed, disabled = false, onLiveCardChange }) => {
  const { playerRef, isPlaying, isLoaded } = useVideo();
  const { registerMedia } = useTimeStats();
  const { exitAll } = useListening();
  const [flipped, setFlipped] = useState(false);
  const [audioBase64, setAudioBase64] = useState('');
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioError, setAudioError] = useState('');
  const [audioRequested, setAudioRequested] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [repeat, setRepeat] = useState(true);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const unregisterRef = useRef<(() => void) | null>(null);
  const requestRef = useRef(0);
  const relocatedPathRef = useRef<string | null>(null);
  const hasStoredAudio = Boolean(highlight.has_sentence_audio);
  const range = useMemo(() => getSourceRange(highlight), [highlight]);
  const isAudioCard = hasStoredAudio || Boolean(range?.completeSentence && isSentenceText(highlight.original_text));
  useEffect(() => {
    onLiveCardChange?.({
      question: isAudioCard && !flipped ? '听原声，辨认句子' : highlight.original_text,
      answer: flipped ? highlight.explanation || '' : '',
      revealed: flipped,
      ratingLabels: isAudioCard
        ? ['完全没听懂', '听懂一部分', '重复后听懂', '一遍听懂']
        : ['重来', '困难', '良好', '简单'],
      nextReview: highlight.next_review,
      interval: highlight.interval,
      repetitions: highlight.repetitions
    });
    return () => onLiveCardChange?.(null);
  }, [onLiveCardChange, isAudioCard, flipped, highlight.original_text, highlight.explanation, highlight.next_review, highlight.interval, highlight.repetitions]);

  const pauseAudio = useCallback(() => audioRef.current?.pause(), []);
  const bindAudio = useCallback((node: HTMLAudioElement | null) => {
    unregisterRef.current?.();
    if (audioRef.current && audioRef.current !== node) audioRef.current.pause();
    audioRef.current = node;
    unregisterRef.current = node ? registerMedia(node, { mediaType: 'review', videoId: highlight.video_path }) : null;
  }, [registerMedia, highlight.video_path]);

  const loadAudio = useCallback(async (sourcePath?: string): Promise<void> => {
    const request = ++requestRef.current;
    pauseAudio();
    setAudioRequested(true);
    setAudioLoading(true);
    setAudioError('');
    setAudioBase64('');
    try {
      let storedError = '';
      if (hasStoredAudio && !sourcePath && !relocatedPathRef.current) {
        try {
          const stored = await ipcClient.readSentenceAudio(highlight.id);
          if (stored.success && stored.audioBase64) {
            if (request === requestRef.current) setAudioBase64(stored.audioBase64);
            return;
          }
          storedError = stored.success ? '收藏音频为空' : stored.error;
        } catch (error) {
          storedError = errorMessage(error, '无法读取收藏音频');
        }
      }
      if (request !== requestRef.current) return;
      const path = sourcePath || relocatedPathRef.current || highlight.video_path;
      if (!path || !range) throw new Error(storedError || '缺少原声及有效的源视频时间范围');
      const result = await ipcClient.extractSentenceAudio({ videoPath: path, ...range });
      if (!result.success) throw new Error(result.error);
      if (request === requestRef.current) setAudioBase64(result.audioBase64);
    } catch (error) {
      if (request === requestRef.current) setAudioError(errorMessage(error, '原声加载失败，请重试'));
    } finally {
      if (request === requestRef.current) setAudioLoading(false);
    }
  }, [hasStoredAudio, highlight.id, highlight.video_path, pauseAudio, range]);

  useEffect(() => {
    if (isAudioCard) void loadAudio();
    return () => {
      requestRef.current += 1;
      pauseAudio();
    };
  }, [isAudioCard, loadAudio, pauseAudio]);

  useEffect(() => { if (isPlaying || disabled) pauseAudio(); }, [isPlaying, disabled, pauseAudio]);
  useEffect(() => { if (flipped) pauseAudio(); }, [flipped, pauseAudio]);
  useEffect(() => { if (audioRef.current) audioRef.current.playbackRate = speed; }, [speed, audioBase64, flipped]);

  const selectSource = async (): Promise<void> => {
    const request = ++requestRef.current;
    setAudioLoading(true);
    try {
      const result = await ipcClient.selectVideo();
      if (request !== requestRef.current) return;
      if (!result.success || !result.path) {
        if (result.error && result.error !== '用户取消选择') setAudioError(result.error);
        return;
      }
      relocatedPathRef.current = result.path;
      await loadAudio(result.path);
    } catch (error) {
      if (request === requestRef.current) setAudioError(errorMessage(error, '选择源视频失败'));
    } finally {
      if (request === requestRef.current) setAudioLoading(false);
    }
  };

  const reveal = (): void => { if (!disabled) setFlipped(true); };
  const renderAudio = () => (
    <Stack spacing={1.25} sx={{ width: '100%' }} onClick={event => event.stopPropagation()}>
      {audioLoading && <Stack direction="row" spacing={1} alignItems="center"><CircularProgress size={18} /><Typography variant="body2">正在准备原声…</Typography></Stack>}
      {audioBase64 && !audioLoading && (
        <>
          <audio ref={bindAudio} aria-label="卡片原声播放器" controls loop={repeat} preload="metadata"
            src={`data:audio/mpeg;base64,${audioBase64}`} onPlay={() => { if (disabled) { pauseAudio(); return; } exitAll(); if (isLoaded) playerRef.current?.pause(); }}
            onError={() => setAudioError('原声播放失败，请重试')} style={{ width: '100%', height: 42 }} />
          <Stack direction="row" justifyContent="center" spacing={1} alignItems="center">
            <Button size="small" disabled={disabled} startIcon={<Repeat />} variant={repeat ? 'contained' : 'outlined'} aria-pressed={repeat} onClick={() => setRepeat(!repeat)}>循环播放</Button>
            <TextField select size="small" value={speed} disabled={disabled} onChange={event => setSpeed(Number(event.target.value))}
              slotProps={{ select: { native: true }, htmlInput: { 'aria-label': '原声播放速度' } }}
              sx={{ '& .MuiOutlinedInput-input': { py: 0.5, fontSize: 12 } }}>
              {[0.6, 0.8, 1, 1.25, 1.5].map(rate => <option key={rate} value={rate}>{rate}×</option>)}
            </TextField>
          </Stack>
        </>
      )}
      {audioError && !audioLoading && <Alert severity="error">{audioError}
        <Stack direction="row" flexWrap="wrap" gap={0.5} sx={{ mt: 0.5 }}>
          <Button size="small" onClick={() => void loadAudio()}>重试</Button>
          {range && <Button size="small" onClick={() => void selectSource()}>重新选择源视频</Button>}
        </Stack>
      </Alert>}
    </Stack>
  );

  const ratingLabels = isAudioCard ? ['完全没听懂', '听懂一部分', '重复后听懂', '一遍听懂'] : ['重来', '困难', '良好', '简单'];
  const ratingStyles = [
    { color: '#a84444', background: '#fff0ef', borderColor: '#efcecc' },
    { color: '#946014', background: '#fff5e5', borderColor: '#f0debd' },
    { color: '#087f73', background: '#e3f4ee', borderColor: '#c8e7dc' },
    { color: '#416da3', background: '#eaf1fb', borderColor: '#d3e1f4' }
  ];
  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (disabled || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
    if ((event.target as HTMLElement).closest('input, select, textarea, audio, [contenteditable="true"]')) return;
    if (!flipped && event.key === 'Enter' && event.target === event.currentTarget) {
      event.preventDefault(); reveal();
    } else if (flipped && /^[1-4]$/.test(event.key)) {
      event.preventDefault(); onReviewed?.((Number(event.key) - 1) as ReviewQuality);
    }
  };

  return (
    <Box tabIndex={0} onKeyDown={handleKeyDown} sx={{ minHeight: 0, width: '100%', display: 'flex', flexDirection: 'column', gap: 1.5, borderRadius: 3, outline: 'none', '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 } }}>
      <Card variant="outlined" onClick={flipped ? undefined : reveal} sx={{ minHeight: 238, borderRadius: '16px', bgcolor: '#fff', color: 'text.primary', overflow: 'hidden', cursor: flipped || disabled ? 'default' : 'pointer' }}>
        <Box sx={{ height: 4, bgcolor: 'primary.main' }} />
        <CardContent sx={{ p: 2.25, display: 'flex', flexDirection: 'column', gap: 2, justifyContent: flipped ? 'flex-start' : 'center', textAlign: flipped ? 'left' : 'center', '&:last-child': { pb: 2.25 } }}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
            <Stack direction="row" spacing={0.75} alignItems="center" sx={{ color: 'primary.dark' }}>
              {isAudioCard ? <Headphones fontSize="small" /> : <TranslateOutlined fontSize="small" />}
              <Typography variant="caption" fontWeight={700}>{isAudioCard ? '原声听力卡' : '词句记忆卡'}</Typography>
            </Stack>
            <Typography variant="caption" color="text.secondary">{flipped ? '答案' : '问题'}</Typography>
          </Stack>
          {!flipped && isAudioCard ? (
            <>
              <Box sx={{ py: 0.75 }}><Typography variant="h6">听一遍，回想原句</Typography><Typography variant="caption" color="text.secondary">可调整速度、循环重听</Typography></Box>
              {renderAudio()}
              <Button variant="contained" fullWidth endIcon={<ArrowForward />} onClick={event => { event.stopPropagation(); reveal(); }} disabled={disabled}>翻面查看原文</Button>
            </>
          ) : (
            <>
              <Typography lang="en" fontWeight={650} sx={{ fontSize: flipped ? '1.28rem' : '1.9rem', lineHeight: 1.4, letterSpacing: '-0.025em', overflowWrap: 'anywhere', py: flipped ? 0 : 1.75 }}>{highlight.original_text}</Typography>
              {flipped ? (
                <>
                  <Box sx={{ bgcolor: '#f4f7f7', borderRadius: 2, p: 1.5, borderLeft: '3px solid', borderColor: 'primary.main' }}><Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{highlight.explanation?.trim() || highlight.user_note?.trim() || '（暂无解释）'}</Typography></Box>
                  {(audioRequested || hasStoredAudio) ? renderAudio() : range && <Button size="small" variant="outlined" onClick={() => void loadAudio()}>播放原声片段</Button>}
                </>
              ) : (
                <>
                  {highlight.context_before && <Typography variant="body2" sx={{ opacity: 0.75 }}>{highlight.context_before} {highlight.original_text} {highlight.context_after}</Typography>}
                  <Button variant="contained" fullWidth endIcon={<ArrowForward />} onClick={event => { event.stopPropagation(); reveal(); }} disabled={disabled}>翻面查看答案</Button>
                </>
              )}
            </>
          )}
        </CardContent>
      </Card>
      {flipped ? <Box>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>你的掌握程度 · 1–4 键评分</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1 }}>
          {ratingLabels.map((label, quality) => <Button key={quality} variant="outlined" disabled={disabled} aria-label={label}
            onClick={() => onReviewed?.(quality as ReviewQuality)} sx={{ minHeight: 44, ...ratingStyles[quality], justifyContent: 'space-between', '&:hover': { ...ratingStyles[quality], filter: 'brightness(0.97)' } }}>
            {label}<Box component="span" aria-hidden="true" sx={{ fontSize: 11, opacity: 0.7, ml: 0.5 }}>{quality + 1}</Box>
          </Button>)}
        </Box>
      </Box> : <Typography variant="caption" color="text.secondary" textAlign="center">选中卡片后按 Enter 翻面</Typography>}
    </Box>
  );
};

export default HighlightCard;
