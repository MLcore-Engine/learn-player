import React, { useId, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, Paper, Stack, TextField, Typography } from '@mui/material';
import { CheckCircleOutline, Headphones, Refresh, Visibility } from '@mui/icons-material';
import { panelSurface } from './LearningPanel';
import { formatDictationScore, scoreDictation, tokenizeDictation } from '../utils/dictation';
import type { DictationDiffStatus, DictationDiffToken, DictationScore, DictationToken } from '../utils/dictation';

export type DictationAttemptType = 'first' | 'retry';

/** Persistence-ready attempt; the parent adds practiceId and video/time metadata. */
export interface DictationGradedAttempt {
  /** Exact, untrimmed text submitted by the learner. */
  answerText: string;
  referenceText: string;
  clipId?: string;
  /** Accuracy from 0 to 100, rounded to one decimal. */
  accuracy: number;
  correctCount: number;
  /** Normalized expanded reference word count. */
  referenceCount: number;
  answerTokenCount: number;
  missingCount: number;
  substitutedCount: number;
  extraCount: number;
  editDistance: number;
  /** First graded submission before any reveal is first; later/revealed attempts are retry. */
  attemptKind: DictationAttemptType;
  /** 1-based count of actual graded submissions for this clip. */
  attemptNumber: number;
  /** Time spent on this attempt, in milliseconds. */
  elapsedMs: number;
  /** Parent-supplied cumulative replay count at submission time. */
  replayCount: number;
  diff: DictationDiffToken[];
}

export interface DictationPracticeProps {
  referenceText: string;
  /** Optional clip identity; changing it resets even when the text is identical. */
  clipId?: string;
  /** Parent-supplied cumulative replay/playback count. */
  replayCount?: number;
  onGradedAttempt?: (attempt: DictationGradedAttempt) => void;
  disabled?: boolean;
}

interface DictationDiffGroup {
  items: DictationDiffToken[];
  status: DictationDiffStatus;
}

const DIFF_LABELS: Record<DictationDiffStatus, string> = {
  correct: '正确',
  missing: '漏词',
  substituted: '错词',
  extra: '多词'
};

const DIFF_STYLES: Record<DictationDiffStatus, { bgcolor: string; color: string; borderColor: string }> = {
  correct: { bgcolor: '#e8f5ef', color: '#086559', borderColor: '#c8e7dc' },
  missing: { bgcolor: '#fff0ef', color: '#a84444', borderColor: '#efcecc' },
  substituted: { bgcolor: '#fff0ef', color: '#a84444', borderColor: '#efcecc' },
  extra: { bgcolor: '#fff5e5', color: '#946014', borderColor: '#f0debd' }
};

function groupDiff(diff: DictationDiffToken[]): DictationDiffGroup[] {
  const groups: DictationDiffToken[][] = [];
  for (const item of diff) {
    const current = groups[groups.length - 1];
    const previous = current?.[current.length - 1];
    const sharesReference = Boolean(
      item.reference && previous?.reference
      && item.reference.surfaceIndex === previous.reference.surfaceIndex
    );
    const sharesAnswer = Boolean(
      item.answer && previous?.answer
      && item.answer.surfaceIndex === previous.answer.surfaceIndex
    );
    if (current && (sharesReference || sharesAnswer)) current.push(item);
    else groups.push([item]);
  }

  return groups.map(items => {
    const statuses = new Set(items.map(item => item.status));
    let status: DictationDiffStatus = 'correct';
    if (statuses.has('substituted')) status = 'substituted';
    else if (statuses.has('missing')) status = 'missing';
    else if (statuses.has('extra')) status = 'extra';
    return { items, status };
  });
}

function uniqueRawWords(tokens: Array<DictationToken | null>): string {
  const seen = new Set<number>();
  const words: string[] = [];
  for (const token of tokens) {
    if (!token || seen.has(token.surfaceIndex)) continue;
    seen.add(token.surfaceIndex);
    words.push(token.raw);
  }
  return words.join(' ');
}

function diffAriaLabel(group: DictationDiffGroup, referenceWords: string, answerWords: string): string {
  switch (group.status) {
    case 'missing':
      return `${DIFF_LABELS.missing}：${referenceWords}`;
    case 'extra':
      return `${DIFF_LABELS.extra}：${answerWords}`;
    case 'substituted':
      return `${DIFF_LABELS.substituted}：${answerWords} → ${referenceWords}`;
    default:
      return `${DIFF_LABELS.correct}：${referenceWords || answerWords}`;
  }
}

function safeReplayCount(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : 0;
}

const DictationPracticeSession: React.FC<DictationPracticeProps> = ({
  referenceText,
  clipId,
  replayCount,
  onGradedAttempt,
  disabled = false
}) => {
  const answerHintId = useId();
  const [answer, setAnswer] = useState('');
  const [result, setResult] = useState<DictationScore | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [lastAttempt, setLastAttempt] = useState<DictationAttemptType>('first');
  const [elapsedMs, setElapsedMs] = useState(0);
  const startedAtRef = useRef(Date.now());
  const gradedCountRef = useRef(0);
  const gradedRef = useRef(false);
  const seenAnswerRef = useRef(false);
  const replays = safeReplayCount(replayCount);
  const hasReference = useMemo(() => tokenizeDictation(referenceText).length > 0, [referenceText]);
  const canSubmit = hasReference && answer.trim().length > 0 && !revealed && !result && !disabled;
  const diffGroups = useMemo(() => groupDiff(result?.diff ?? []), [result]);

  const submit = (): void => {
    if (!canSubmit || gradedRef.current) return;
    gradedRef.current = true;
    const nextAttemptNumber = gradedCountRef.current + 1;
    gradedCountRef.current = nextAttemptNumber;
    const attempt: DictationAttemptType = nextAttemptNumber === 1 && !seenAnswerRef.current ? 'first' : 'retry';
    const nextResult = scoreDictation(referenceText, answer);
    const nextElapsedMs = Math.max(0, Date.now() - startedAtRef.current);

    setResult(nextResult);
    setLastAttempt(attempt);
    setElapsedMs(nextElapsedMs);
    onGradedAttempt?.({
      answerText: answer,
      referenceText,
      clipId,
      accuracy: nextResult.accuracy,
      correctCount: nextResult.correctCount,
      referenceCount: nextResult.referenceTokenCount,
      answerTokenCount: nextResult.answerTokenCount,
      missingCount: nextResult.missingCount,
      substitutedCount: nextResult.substitutedCount,
      extraCount: nextResult.extraCount,
      editDistance: nextResult.editDistance,
      attemptKind: attempt,
      attemptNumber: nextAttemptNumber,
      elapsedMs: nextElapsedMs,
      replayCount: replays,
      diff: nextResult.diff
    });
  };

  const reveal = (): void => {
    if (disabled || !hasReference) return;
    seenAnswerRef.current = true;
    setRevealed(true);
  };

  const retry = (): void => {
    if (disabled) return;
    gradedRef.current = false;
    startedAtRef.current = Date.now();
    setAnswer('');
    setResult(null);
    setRevealed(false);
    setElapsedMs(0);
  };

  const handleAnswerKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  };

  const renderReference = (): React.ReactNode => (
    <Box sx={{ mt: 1.5, p: 1.25, bgcolor: '#f4f7f7', borderRadius: 2, borderLeft: '3px solid', borderColor: 'primary.main' }}>
      <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 0.4 }}>原文</Typography>
      <Typography lang="en" component="p" sx={{ fontSize: '1.05rem', lineHeight: 1.75, overflowWrap: 'anywhere' }}>
        {referenceText}
      </Typography>
    </Box>
  );

  const renderCompose = (): React.ReactNode => (
    <Box>
      <TextField
        autoFocus={!disabled && !revealed}
        fullWidth
        multiline
        minRows={3}
        value={answer}
        onChange={event => setAnswer(event.target.value)}
        onKeyDown={handleAnswerKeyDown}
        disabled={disabled || revealed}
        placeholder="写下你听到的英文…"
        slotProps={{
          htmlInput: {
            'aria-label': '听写答案',
            'aria-describedby': answerHintId,
            spellCheck: false,
            autoCapitalize: 'none',
            autoCorrect: 'off',
            maxLength: 4000
          }
        }}
        sx={{ '& .MuiInputBase-input': { fontSize: '1rem', lineHeight: 1.7 } }}
      />
      <Typography id={answerHintId} variant="caption" color="text.secondary" display="block" sx={{ mt: 0.75 }}>
        {revealed ? '原文已显示，重新听写后的作答会记为重试。' : '不区分大小写、标点及常见缩写 · Ctrl / ⌘ + Enter 提交'}
      </Typography>
      {revealed && renderReference()}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={0.75} sx={{ mt: 1.25, justifyContent: 'flex-end' }}>
        {!revealed && (
          <Button type="button" variant="contained" startIcon={<CheckCircleOutline />} disabled={!canSubmit} onClick={submit}
            sx={{ width: { xs: '100%', sm: 'auto' } }}>
            提交判分
          </Button>
        )}
        <Button type="button" variant="outlined" startIcon={revealed ? <Refresh /> : <Visibility />} disabled={disabled}
          onClick={revealed ? retry : reveal} sx={{ width: { xs: '100%', sm: 'auto' } }}>
          {revealed ? '重新听写' : '显示原文'}
        </Button>
      </Stack>
    </Box>
  );

  const renderResult = (current: DictationScore): React.ReactNode => {
    const scoreColor = current.accuracy >= 85 ? 'success.main' : current.accuracy >= 60 ? 'warning.main' : 'error.main';
    return (
      <Box role="region" aria-label="听写结果" data-testid="dictation-result">
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} alignItems={{ xs: 'flex-start', sm: 'center' }} justifyContent="space-between">
          <Box>
            <Typography variant="h4" component="p" color={scoreColor} aria-live="polite" data-testid="dictation-score"
              sx={{ fontWeight: 720, lineHeight: 1.15, letterSpacing: '-0.04em', fontVariantNumeric: 'tabular-nums' }}>
              {formatDictationScore(current.accuracy)}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              正确 {current.correctCount}/{current.referenceTokenCount}
            </Typography>
          </Box>
          <Stack direction="row" flexWrap="wrap" gap={0.6}>
            <Chip size="small" variant="outlined" label={`漏词 ${current.missingCount}`}
              sx={{ ...DIFF_STYLES.missing, bgcolor: 'transparent' }} />
            <Chip size="small" variant="outlined" label={`错词 ${current.substitutedCount}`}
              sx={{ ...DIFF_STYLES.substituted, bgcolor: 'transparent' }} />
            <Chip size="small" variant="outlined" label={`多词 ${current.extraCount}`}
              sx={{ ...DIFF_STYLES.extra, bgcolor: 'transparent' }} />
          </Stack>
        </Stack>
        <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>
          {lastAttempt === 'first' ? '首次作答' : '重试作答'} · 用时 {(elapsedMs / 1000).toFixed(1)} 秒
        </Typography>
        {renderReference()}
        <Box component="ul" aria-label="逐词纠错明细" sx={{
          display: 'flex', flexWrap: 'wrap', gap: 0.6, listStyle: 'none', p: 0, m: 0,
          mt: 1.25, maxHeight: 260, overflowY: 'auto', overflowX: 'hidden'
        }}>
          {diffGroups.map((group, index) => {
            const referenceWords = uniqueRawWords(group.items.map(item => item.reference));
            const answerWords = uniqueRawWords(group.items.map(item => item.answer));
            const primaryWords = group.status === 'extra' ? answerWords : referenceWords || answerWords;
            const title = group.status === 'correct' && answerWords && answerWords !== referenceWords
              ? `你的答案：${answerWords}`
              : undefined;
            return (
              <Box component="li" key={`${index}-${group.status}`} aria-label={diffAriaLabel(group, referenceWords, answerWords)}
                title={title} data-diff-status={group.status}
                sx={{
                  ...DIFF_STYLES[group.status], display: 'inline-flex', alignItems: 'center', gap: 0.35,
                  px: 0.7, py: 0.35, border: '1px solid', borderRadius: 1, fontSize: '0.86rem',
                  overflowWrap: 'anywhere'
                }}>
                {group.status === 'substituted' ? (
                  <>
                    <Box component="span" lang="en" sx={{ textDecoration: 'line-through', opacity: 0.72 }}>{answerWords}</Box>
                    <Box component="span" aria-hidden="true">→</Box>
                    <Box component="span" lang="en">{referenceWords}</Box>
                  </>
                ) : (
                  <Box component="span" lang="en" sx={group.status === 'extra' ? { textDecoration: 'line-through' } : undefined}>
                    {primaryWords}
                  </Box>
                )}
              </Box>
            );
          })}
        </Box>
        <Stack direction="row" justifyContent="flex-end" sx={{ mt: 1.5 }}>
          <Button type="button" variant="outlined" startIcon={<Refresh />} disabled={disabled} onClick={retry}
            sx={{ width: { xs: '100%', sm: 'auto' } }}>
            重新听写
          </Button>
        </Stack>
      </Box>
    );
  };

  return (
    <Paper variant="outlined" sx={{ ...panelSurface, width: '100%', bgcolor: '#fff' }}>
      <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1.25 }}>
        <Headphones fontSize="small" color="primary" />
        <Box sx={{ minWidth: 0 }}>
          <Typography component="h3" variant="subtitle2">单句听写</Typography>
          <Typography variant="caption" color="text.secondary">离线判分 · 重听 {replays} 次</Typography>
        </Box>
      </Stack>
      {!hasReference ? (
        <Alert severity="info">暂无可听写的句子，请先提取或打开收藏。</Alert>
      ) : result ? renderResult(result) : renderCompose()}
    </Paper>
  );
};

/**
 * Embedded dictation mode. The internal key makes clip changes atomic: no old
 * result or draft can flash against a new reference. If clipId is omitted,
 * parents should still key this component by clip identity for same-text clips.
 */
const DictationPractice: React.FC<DictationPracticeProps> = (props) => {
  const identity = JSON.stringify([props.clipId ?? null, props.referenceText]);
  return <DictationPracticeSession key={identity} {...props} />;
};

export default DictationPractice;
