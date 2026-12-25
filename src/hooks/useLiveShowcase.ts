import { useEffect, useState } from 'react';
import { ipcClient } from '../services/ipcClient';
import { EMPTY_LIVE_SHOWCASE, type LiveFeature, type LiveShowcase, type LiveReviewCard, type LiveSentenceLoopMode, type LiveStoryCard } from '../types/live';
import type { SentenceStudy } from './useSentenceStudy';
import { maskLiveSensitiveText } from '../utils/liveSnapshot';
import { formatLocalDate } from '../utils/localDate';

export interface LiveShowcaseListeningState {
  mode: LiveSentenceLoopMode;
  loopCount: number;
  loopsDone: number;
  autoPause: boolean;
}

/** Only display fields needed for the public learning cards; never pass DB rows. */
export function useLiveShowcase(active: boolean, feature: LiveFeature, sentenceStudy: SentenceStudy, explaining: boolean, reviewCard: LiveReviewCard | null, story: LiveStoryCard | null, listening?: LiveShowcaseListeningState): LiveShowcase {
  const [data, setData] = useState<Pick<LiveShowcase, 'review' | 'plan' | 'records'>>(EMPTY_LIVE_SHOWCASE);
  useEffect(() => {
    if (!active || !ipcClient.isAvailable()) return undefined;
    let alive = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const [stats, plan, records] = await Promise.allSettled([
          ipcClient.getHighlightsStats(), ipcClient.getCurrentStudyPlan(), ipcClient.getTodayHighlights()
        ]);
        if (!alive) return;
        const s = stats.status === 'fulfilled' && !stats.value.error ? stats.value : null;
        const p = plan.status === 'fulfilled' && plan.value && !('error' in plan.value) ? plan.value : null;
        const r = records.status === 'fulfilled' && Array.isArray(records.value) ? records.value : [];
        const structured = p?.structuredPlan;
        const completedDates = [...new Set((p?.completedDates ?? []).filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date)))];
        const dailyFocus = (structured?.dailyFocus ?? []).map(item => maskLiveSensitiveText(item || '').trim()).filter(Boolean);
        const recommendations = (structured?.recommendations ?? []).map(item => maskLiveSensitiveText(item || '').trim()).filter(Boolean);
        const today = formatLocalDate();
        setData({
          review: s ? { total: s.totalHighlights, due: s.dueHighlights ?? s.pendingHighlights, mastered: s.masteredHighlights, today: s.todayReviewed, streak: s.streakDays } : null,
          plan: p ? {
            days: p.days,
            progress: p.progress,
            goal: maskLiveSensitiveText(structured?.weeklyGoal || structured?.focus || dailyFocus.join('；') || ''),
            completedDates,
            todayChecked: completedDates.includes(today),
            dailyFocus,
            recommendations,
            dueCount: structured?.dueCount ?? 0
          } : null,
          records: [...new Set(r.map(item => maskLiveSensitiveText(item.original_text || '').slice(0, 100)).filter(Boolean))].slice(0, 8)
        });
      } finally { pending = false; }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 5_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [active]);

  const clip = sentenceStudy.clip;
  return {
    ...data,
    feature,
    transcript: [],
    sentence: clip ? {
      text: maskLiveSensitiveText(clip.text), start: clip.start, end: clip.end, saved: sentenceStudy.isSaved,
      ...(listening ? {
        loopMode: listening.mode, loopCount: listening.loopCount,
        loopsDone: listening.loopsDone, autoPause: listening.autoPause
      } : {})
    } : null,
    reviewCard: feature === 'review' && reviewCard ? {
      question: maskLiveSensitiveText(reviewCard.question),
      answer: reviewCard.revealed ? maskLiveSensitiveText(reviewCard.answer) : '',
      revealed: reviewCard.revealed,
      ...(reviewCard.ratingLabels ? { ratingLabels: reviewCard.ratingLabels.map(label => maskLiveSensitiveText(label)) } : {}),
      ...(reviewCard.nextReview !== undefined ? { nextReview: reviewCard.nextReview ? maskLiveSensitiveText(reviewCard.nextReview) : null } : {}),
      ...(reviewCard.interval !== undefined ? { interval: reviewCard.interval } : {}),
      ...(reviewCard.repetitions !== undefined ? { repetitions: reviewCard.repetitions } : {})
    } : null,
    story: feature === 'summary' && story ? { ...story, title: maskLiveSensitiveText(story.title), english: maskLiveSensitiveText(story.english), translation: maskLiveSensitiveText(story.translation) } : null
  };
}
