import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Alert, Box, Typography, Button, LinearProgress, Stack } from '@mui/material';
import { CheckCircleOutline, Refresh, HeadphonesOutlined } from '@mui/icons-material';
import { LearningPage, PanelSection, PanelLoading, PanelError } from '../LearningPanel';
import HighlightCard from '../HighlightCard';
import { getDueHighlights, submitReview } from '../../services/highlightService';
import { ipcClient } from '../../services/ipcClient';
import type { Highlight, HighlightsStats, ReviewQuality } from '../../types/highlight';
import type { LiveReviewCard } from '../../types/live';

type Phase = 'loading' | 'reviewing' | 'empty' | 'done' | 'error';

const BATCH_SIZE = 20;

export interface ReviewTabProps {
  onBackToSubtitle?: () => void;
  onOpenStudy?: () => void;
  onLiveCardChange?: (card: LiveReviewCard | null) => void;
}

/**
 * 复习 Tab —— 每批加载 20 张，评分成功后才推进，直到真实到期队列为空。
 */
const ReviewTab: React.FC<ReviewTabProps> = ({ onBackToSubtitle, onOpenStudy, onLiveCardChange }) => {
  const [phase, setPhase] = useState<Phase>('loading');
  const [cards, setCards] = useState<Highlight[]>([]);
  const [index, setIndex] = useState<number>(0);
  const [stats, setStats] = useState<HighlightsStats | null>(null);
  const [completedCount, setCompletedCount] = useState<number>(0);
  const [remainingDue, setRemainingDue] = useState<number>(0);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [reviewError, setReviewError] = useState<string>('');

  const sessionRef = useRef<number>(0);
  const loadRequestRef = useRef<number>(0);
  const reviewInFlightRef = useRef<boolean>(false);
  const activeReviewRef = useRef<{ session: number; id: string } | null>(null);
  const cardsRef = useRef<Highlight[]>([]);
  const indexRef = useRef<number>(0);
  const completedRef = useRef<number>(0);

  const loadBatch = useCallback(async (session: number): Promise<void> => {
    const request = ++loadRequestRef.current;
    setPhase('loading');
    setError('');
    setReviewError('');

    try {
      const [dueResult, statsResult] = await Promise.all([
        // 只排除用户主动归档的词。不能用 status='learning' 过滤：status 现在会
        // 随复习推进到 reviewed/mastered，那样还没到期的词会被永久漏出队列。
        getDueHighlights({ limit: BATCH_SIZE, excludeStatus: 'archived' }),
        ipcClient.getHighlightsStats()
      ]);

      if (sessionRef.current !== session || loadRequestRef.current !== request) return;
      if (dueResult && 'error' in dueResult && dueResult.error) throw new Error(dueResult.error);
      if (statsResult && statsResult.error) throw new Error(statsResult.error);

      const list = Array.isArray(dueResult) ? dueResult : [];
      setStats(statsResult || null);
      cardsRef.current = list;
      indexRef.current = 0;
      setCards(list);
      setIndex(0);

      const dueCount = statsResult?.dueHighlights ?? list.length;
      if (list.length === 0) {
        // 是否完成以真实到期队列为准，不单凭统计字段推断。
        if (dueCount > 0) throw new Error('仍有到期卡片，请重试加载');
        setRemainingDue(0);
        setPhase(completedRef.current > 0 ? 'done' : 'empty');
        return;
      }

      setRemainingDue(Math.max(list.length, dueCount));
      setPhase('reviewing');
    } catch (e) {
      if (sessionRef.current !== session || loadRequestRef.current !== request) return;
      console.error('ReviewTab 加载失败:', e);
      setError((e as Error).message || '加载失败');
      setPhase('error');
    }
  }, []);

  const startSession = useCallback((): void => {
    const session = ++sessionRef.current;
    ++loadRequestRef.current;
    reviewInFlightRef.current = false;
    activeReviewRef.current = null;
    completedRef.current = 0;
    cardsRef.current = [];
    indexRef.current = 0;
    setCards([]);
    setIndex(0);
    setCompletedCount(0);
    setRemainingDue(0);
    setSubmitting(false);
    setStats(null);
    void loadBatch(session);
  }, [loadBatch]);

  useEffect(() => {
    startSession();
    return () => {
      // 卸载或 StrictMode 重挂载时，让旧加载/旧评分结果失效。
      sessionRef.current += 1;
      loadRequestRef.current += 1;
      reviewInFlightRef.current = false;
      activeReviewRef.current = null;
    };
  }, [startSession]);

  const retryLoad = useCallback((): void => {
    if (cardsRef.current.length > 0 || completedRef.current > 0) {
      void loadBatch(sessionRef.current);
    } else {
      startSession();
    }
  }, [loadBatch, startSession]);

  const handleReviewed = useCallback(
    async (quality: ReviewQuality): Promise<void> => {
      if (reviewInFlightRef.current) return;
      const current = cardsRef.current[indexRef.current];
      if (!current) return;

      const session = sessionRef.current;
      const token = { session, id: current.id };
      activeReviewRef.current = token;
      reviewInFlightRef.current = true;
      setSubmitting(true);
      setReviewError('');

      try {
        const result = await submitReview(current.id, quality);
        if (sessionRef.current !== session || activeReviewRef.current !== token) return;
        if (!result?.success) throw new Error(result?.error || '评分保存失败，请重试');

        const next = indexRef.current + 1;
        completedRef.current += 1;
        setCompletedCount(completedRef.current);
        setStats(previous => previous ? { ...previous, todayReviewed: previous.todayReviewed + 1 } : previous);
        setRemainingDue((previous) => Math.max(0, previous - 1));
        reviewInFlightRef.current = false;
        activeReviewRef.current = null;
        setSubmitting(false);

        if (next < cardsRef.current.length) {
          indexRef.current = next;
          setIndex(next);
        } else {
          // 本批结束后重新取到期队列；只有返回空数组才提示完成。
          void loadBatch(session);
        }
      } catch (e) {
        if (sessionRef.current !== session || activeReviewRef.current !== token) return;
        console.error('submitReview 失败:', e);
        setReviewError((e as Error).message || '评分保存失败，请重试');
        reviewInFlightRef.current = false;
        activeReviewRef.current = null;
        setSubmitting(false);
        // 不清空 flipped，也不推进 index：保留原卡供用户重试。
      }
    },
    [loadBatch]
  );

  const totalInSession = completedCount + remainingDue;
  const progress = totalInSession ? Math.round(completedCount / totalInSession * 100) : 100;
  const renderProgress = () => (
    <PanelSection>
      <Stack direction="row" justifyContent="space-between" alignItems="flex-end" gap={1}>
        <Box>
          <Typography variant="caption" color="text.secondary">剩余到期</Typography>
          <Typography sx={{ fontSize: 34, lineHeight: 1.15, fontWeight: 720, letterSpacing: '-0.055em', fontVariantNumeric: 'tabular-nums' }}>{remainingDue}<Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 0.75 }}>张</Typography></Typography>
        </Box>
        <Box sx={{ textAlign: 'right' }}>
          <Typography variant="caption" color="text.secondary">今日已复习</Typography>
          <Typography variant="h6" color="primary.main">{stats?.todayReviewed ?? 0}</Typography>
        </Box>
      </Stack>
      <LinearProgress variant="determinate" value={progress} sx={{ mt: 1.5, mb: 0.75 }} aria-label="本轮复习进度" />
      <Typography variant="caption" color="text.secondary">本次完成 {completedCount} · 剩余到期 {remainingDue}</Typography>
    </PanelSection>
  );

  const renderBody = (): React.ReactNode => {
    if (phase === 'loading') return <PanelLoading label={completedCount > 0 ? '正在加载下一批…' : '正在加载复习卡片…'} />;
    if (phase === 'error') return <PanelError message={`加载失败：${error}`} onRetry={retryLoad} />;

    if (phase === 'reviewing') {
      const current = cards[index];
      return (
        <>
          {renderProgress()}
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ px: 0.25 }}>
            <Typography variant="caption" color="text.secondary">第 {index + 1} / {cards.length} 张（本批）</Typography>
            {submitting && <Typography variant="caption" color="primary.main">保存评分中…</Typography>}
          </Stack>
          {reviewError && <Alert severity="error">{reviewError}</Alert>}
          <HighlightCard key={current.id} highlight={current} onReviewed={handleReviewed} disabled={submitting} onLiveCardChange={onLiveCardChange} />
        </>
      );
    }

    const msg = phase === 'done' ? '今日复习完成 🎉' : '今日没有需要复习的卡片';
    return (
      <>
        {renderProgress()}
        <PanelSection>
          <Stack alignItems="center" spacing={1.5} sx={{ py: 2, textAlign: 'center' }}>
            <Box sx={{ width: 56, height: 56, borderRadius: '18px', display: 'grid', placeItems: 'center', bgcolor: '#e4f4ee', color: 'primary.main' }}><CheckCircleOutline sx={{ fontSize: 30 }} /></Box>
            <Typography variant="h6">{msg}</Typography>
            <Typography variant="body2" color="text.secondary">本次完成 {completedCount} 张 · 剩余到期 {remainingDue} 张</Typography>
            <Typography variant="body2" color="text.secondary">继续收藏难句和生词，到期后会自动加入复习。</Typography>
            {onOpenStudy && <Button fullWidth variant="contained" startIcon={<HeadphonesOutlined />} onClick={onOpenStudy}>继续单句学习</Button>}
          </Stack>
        </PanelSection>
        {stats && <PanelSection title="学习积累">
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 1 }}>
            {[['学习记录', stats.totalHighlights], ['已掌握', stats.masteredHighlights], ['连续天数', stats.streakDays]].map(([label, value]) => (
              <Box key={label} sx={{ textAlign: 'center', py: 1, bgcolor: 'background.default', borderRadius: 2 }}>
                <Typography variant="h6">{value ?? 0}</Typography><Typography variant="caption" color="text.secondary">{label}</Typography>
              </Box>
            ))}
          </Box>
        </PanelSection>}
      </>
    );
  };

  return (
    <LearningPage title="今日复习" description="按记忆进度安排的复习卡片" onBack={onBackToSubtitle}
      action={<Button size="small" startIcon={<Refresh />} onClick={startSession} disabled={submitting}>刷新</Button>}>
      {renderBody()}
    </LearningPage>
  );
};

export default ReviewTab;
