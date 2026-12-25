import { renderHook, waitFor } from '@testing-library/react';
import { ipcClient } from '../services/ipcClient';
import { useLiveShowcase } from './useLiveShowcase';
import type { SentenceStudy } from './useSentenceStudy';
import type { LiveFeature, LiveReviewCard } from '../types/live';
import { formatLocalDate } from '../utils/localDate';

jest.mock('../services/ipcClient', () => ({
  ipcClient: {
    isAvailable: jest.fn(),
    getHighlightsStats: jest.fn(),
    getCurrentStudyPlan: jest.fn(),
    getTodayHighlights: jest.fn()
  }
}));

const mockedClient = jest.mocked(ipcClient);
const today = formatLocalDate();

const sentenceStudy = {
  clip: {
    videoPath: '/private/video.mp4',
    start: 6,
    end: 10,
    text: 'A real sentence.',
    audioBase64: ''
  },
  busy: null,
  error: '',
  saved: [],
  savedLoading: false,
  savedError: '',
  isSaved: true
} as unknown as SentenceStudy;

beforeEach(() => {
  jest.clearAllMocks();
  mockedClient.isAvailable.mockReturnValue(true);
  mockedClient.getHighlightsStats.mockResolvedValue({
    totalHighlights: 12,
    dueHighlights: 3,
    pendingHighlights: 3,
    learningHighlights: 7,
    reviewedHighlights: 2,
    archivedHighlights: 1,
    masteredHighlights: 2,
    totalVideos: 4,
    todayReviewed: 2,
    streakDays: 5
  });
  mockedClient.getCurrentStudyPlan.mockResolvedValue({
    id: 1,
    plan_data: '',
    structured_plan: null,
    structuredPlan: {
      days: 7,
      focus: 'listening',
      stats: {},
      weeklyGoal: '每天 20 分钟',
      dailyFocus: ['精听 3 句', '复习 20 个词'],
      recommendations: ['睡前复盘'],
      dueCount: 12
    },
    days: 7,
    status: 'active',
    progress: 43,
    completedDates: [today, '2026-12-24'],
    created_at: '2026-12-20T00:00:00.000Z',
    updated_at: '2026-12-25T00:00:00.000Z'
  });
  mockedClient.getTodayHighlights.mockResolvedValue([
    { original_text: 'agree /Users/xg/private.mp4' },
    { original_text: 'agree /Users/xg/private.mp4' }
  ] as never);
});

it('builds public live cards from real learning state without exposing paths', async () => {
  const reviewCard: LiveReviewCard = {
    question: 'agree', answer: '同意', revealed: true,
    ratingLabels: ['重来', '困难', '良好', '简单'],
    nextReview: '2026-12-26', interval: 6, repetitions: 2
  };
  const { result } = renderHook(() => useLiveShowcase(
    true, 'review', sentenceStudy, false, reviewCard, null,
    { mode: 'sentence', loopCount: 5, loopsDone: 2, autoPause: true }
  ));

  await waitFor(() => expect(result.current.plan?.dailyFocus).toEqual(['精听 3 句', '复习 20 个词']));
  expect(result.current.review).toMatchObject({ total: 12, due: 3, mastered: 2, today: 2, streak: 5 });
  expect(result.current.sentence).toMatchObject({
    text: 'A real sentence.', loopMode: 'sentence', loopCount: 5, loopsDone: 2, autoPause: true
  });
  expect(result.current.reviewCard).toEqual({
    question: 'agree', answer: '同意', revealed: true,
    ratingLabels: ['重来', '困难', '良好', '简单'],
    nextReview: '2026-12-26', interval: 6, repetitions: 2
  });
  expect(result.current.plan).toMatchObject({
    days: 7, progress: 43, todayChecked: true, dueCount: 12,
    dailyFocus: ['精听 3 句', '复习 20 个词'], recommendations: ['睡前复盘']
  });
  expect(result.current.records).toHaveLength(1);
  expect(JSON.stringify(result.current)).not.toContain('/Users/xg/private.mp4');
  expect(JSON.stringify(result.current)).not.toContain('/private/video.mp4');
});

it('does not refetch learning data for rapid feature or card changes', async () => {
  const { result, rerender, unmount } = renderHook(
    ({ feature, explaining, reviewCard, study }) => useLiveShowcase(
      true, feature, study, explaining, reviewCard, null
    ),
    {
      initialProps: {
        feature: 'transcript' as LiveFeature,
        explaining: false,
        reviewCard: null as LiveReviewCard | null,
        study: sentenceStudy
      }
    }
  );

  await waitFor(() => expect(result.current.plan?.days).toBe(7));
  expect(mockedClient.getCurrentStudyPlan).toHaveBeenCalledTimes(1);
  expect(mockedClient.getHighlightsStats).toHaveBeenCalledTimes(1);
  expect(mockedClient.getTodayHighlights).toHaveBeenCalledTimes(1);

  const card: LiveReviewCard = {
    question: 'agree', answer: '同意', revealed: true, ratingLabels: ['良好']
  };
  rerender({ feature: 'review', explaining: true, reviewCard: card, study: { ...sentenceStudy, isSaved: false } });
  rerender({ feature: 'plan', explaining: false, reviewCard: null, study: sentenceStudy });

  expect(mockedClient.getCurrentStudyPlan).toHaveBeenCalledTimes(1);
  expect(mockedClient.getHighlightsStats).toHaveBeenCalledTimes(1);
  expect(mockedClient.getTodayHighlights).toHaveBeenCalledTimes(1);
  expect(result.current.feature).toBe('plan');
  unmount();
});
