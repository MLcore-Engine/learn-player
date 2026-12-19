import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ReviewTab from './ReviewTab';
import { getDueHighlights, submitReview } from '../../services/highlightService';
import { ipcClient } from '../../services/ipcClient';
import type { Highlight, HighlightsStats, SubmitReviewResult } from '../../types/highlight';

jest.mock('../../services/highlightService', () => ({
  getDueHighlights: jest.fn(),
  submitReview: jest.fn()
}));

jest.mock('../../services/ipcClient', () => ({
  ipcClient: { getHighlightsStats: jest.fn() }
}));

jest.mock('../../contexts/ListeningContext', () => ({
  useListening: () => ({ playSegment: jest.fn() })
}));

// ReviewTab 的分页/提交状态用轻量卡片验证；翻转与音频行为由 HighlightCard 单测覆盖。
jest.mock('../HighlightCard', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: ({
      highlight,
      onReviewed,
      disabled
    }: {
      highlight: { id: string; original_text: string };
      onReviewed?: (quality: 0 | 1 | 2 | 3) => void;
      disabled?: boolean;
    }) => {
      const [flipped, setFlipped] = React.useState(false);
      return (
        <div>
          <span>{highlight.original_text}</span>
          <button disabled={disabled} onClick={() => setFlipped(true)}>翻卡</button>
          {flipped && (
            <button disabled={disabled} onClick={() => onReviewed?.(2)}>良好</button>
          )}
        </div>
      );
    }
  };
});

const mockGetDue = getDueHighlights as jest.MockedFunction<typeof getDueHighlights>;
const mockSubmitReview = submitReview as jest.MockedFunction<typeof submitReview>;
const mockGetStats = ipcClient.getHighlightsStats as jest.MockedFunction<typeof ipcClient.getHighlightsStats>;

const makeHighlight = (id: number, overrides: Partial<Highlight> = {}): Highlight => ({
  id: `highlight-${id}`,
  video_path: '/videos/A.mp4',
  video_title: 'A',
  start_time: id,
  end_time: null,
  original_text: `word-${id}`,
  context_before: null,
  context_after: null,
  explanation: `解释-${id}`,
  user_note: null,
  language: 'en',
  status: 'learning',
  ease: 2.5,
  interval: 0,
  repetitions: 0,
  next_review: null,
  last_review: null,
  query_count: 1,
  last_queried_at: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  ...overrides
});

const makeStats = (dueHighlights: number, learningHighlights = dueHighlights): HighlightsStats => ({
  totalHighlights: 30,
  dueHighlights,
  learningHighlights,
  pendingHighlights: dueHighlights,
  reviewedHighlights: 2,
  archivedHighlights: 1,
  masteredHighlights: 3,
  totalVideos: 2,
  todayReviewed: 0,
  streakDays: 1
});

const flipAndRate = (text: string): void => {
  expect(screen.getByText(text)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '翻卡' }));
  fireEvent.click(screen.getByRole('button', { name: '良好' }));
};

beforeEach(() => {
  jest.resetAllMocks();
  mockGetDue.mockResolvedValue([]);
  mockGetStats.mockResolvedValue(makeStats(0));
  mockSubmitReview.mockResolvedValue({ success: true });
});

describe('ReviewTab R02', () => {
  it('评分失败时保留已翻面的原卡、显示错误并允许重试', async () => {
    const card = makeHighlight(1);
    mockGetDue.mockResolvedValueOnce([card]).mockResolvedValueOnce([]);
    mockGetStats.mockResolvedValueOnce(makeStats(1)).mockResolvedValueOnce(makeStats(0));
    mockSubmitReview
      .mockResolvedValueOnce({ error: '数据库写入失败' })
      .mockResolvedValueOnce({ success: true });

    render(<ReviewTab />);
    await screen.findByText(card.original_text);
    flipAndRate(card.original_text);

    expect(await screen.findByText(/数据库写入失败/)).toBeInTheDocument();
    expect(screen.getByText(card.original_text)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '良好' })).toBeEnabled();
    expect(screen.getByText(/本次完成 0 · 剩余到期 1/)).toBeInTheDocument();
    expect(mockGetDue).toHaveBeenCalledTimes(1);
    expect(mockSubmitReview).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '良好' }));
    expect(await screen.findByText('今日复习完成 🎉')).toBeInTheDocument();
    expect(mockSubmitReview).toHaveBeenCalledTimes(2);
    expect(mockGetDue).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/本次完成 1 张 · 剩余到期 0 张/)).toBeInTheDocument();
  });

  it('提交期间禁用重复评分和刷新', async () => {
    const card = makeHighlight(1);
    let resolveReview!: (result: SubmitReviewResult) => void;
    mockGetDue.mockResolvedValueOnce([card]).mockResolvedValueOnce([]);
    mockGetStats.mockResolvedValueOnce(makeStats(1)).mockResolvedValueOnce(makeStats(0));
    mockSubmitReview.mockReturnValueOnce(new Promise<SubmitReviewResult>((resolve) => {
      resolveReview = resolve;
    }));

    render(<ReviewTab />);
    await screen.findByText(card.original_text);
    fireEvent.click(screen.getByRole('button', { name: '翻卡' }));
    const rating = screen.getByRole('button', { name: '良好' });
    fireEvent.click(rating);

    expect(rating).toBeDisabled();
    expect(screen.getByRole('button', { name: '刷新' })).toBeDisabled();
    fireEvent.click(rating);
    expect(mockSubmitReview).toHaveBeenCalledTimes(1);

    await act(async () => { resolveReview({ success: true }); });
    expect(await screen.findByText('今日复习完成 🎉')).toBeInTheDocument();
  });

  it('25 张卡片按每批 20 张续载，全部成功后才提示完成', async () => {
    const cards = Array.from({ length: 25 }, (_, index) => makeHighlight(index + 1));
    mockGetDue
      .mockResolvedValueOnce(cards.slice(0, 20))
      .mockResolvedValueOnce(cards.slice(20))
      .mockResolvedValueOnce([]);
    mockGetStats
      .mockResolvedValueOnce(makeStats(25))
      .mockResolvedValueOnce(makeStats(5))
      .mockResolvedValueOnce(makeStats(0));

    render(<ReviewTab />);
    await screen.findByText(cards[0].original_text);
    expect(mockGetDue).toHaveBeenNthCalledWith(1, { limit: 20, excludeStatus: 'archived' });
    expect(screen.getByText(/本次完成 0 · 剩余到期 25/)).toBeInTheDocument();

    for (const card of cards.slice(0, 20)) {
      await screen.findByText(card.original_text);
      flipAndRate(card.original_text);
    }

    await screen.findByText(cards[20].original_text);
    expect(mockGetDue).toHaveBeenCalledTimes(2);
    expect(mockGetDue).toHaveBeenNthCalledWith(2, { limit: 20, excludeStatus: 'archived' });
    expect(screen.getByText(/第 1 \/ 5 张/)).toBeInTheDocument();
    expect(screen.getByText(/本次完成 20 · 剩余到期 5/)).toBeInTheDocument();

    for (const card of cards.slice(20)) {
      await screen.findByText(card.original_text);
      flipAndRate(card.original_text);
    }

    expect(await screen.findByText('今日复习完成 🎉')).toBeInTheDocument();
    expect(mockGetDue).toHaveBeenCalledTimes(3);
    expect(mockSubmitReview).toHaveBeenCalledTimes(25);
    expect(screen.getByText(/本次完成 25 张 · 剩余到期 0 张/)).toBeInTheDocument();
  }, 15000);

  it('刷新后旧加载结果不会覆盖新会话的卡片', async () => {
    const oldCard = makeHighlight(1, { original_text: 'old-loaded-card' });
    const newCard = makeHighlight(2, { original_text: 'new-loaded-card' });
    let resolveOldLoad!: (result: Highlight[]) => void;
    mockGetDue
      .mockReturnValueOnce(new Promise<Highlight[]>((resolve) => {
        resolveOldLoad = resolve;
      }))
      .mockResolvedValueOnce([newCard]);
    mockGetStats.mockResolvedValue(makeStats(1));

    render(<ReviewTab />);
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    await screen.findByText(newCard.original_text);

    await act(async () => { resolveOldLoad([oldCard]); });
    expect(screen.getByText(newCard.original_text)).toBeInTheDocument();
    expect(screen.queryByText(oldCard.original_text)).not.toBeInTheDocument();
    expect(mockGetDue).toHaveBeenCalledTimes(2);
  });

  it('旧卡片异步评分结果不会覆盖新会话的卡片', async () => {
    const oldCard = makeHighlight(1, { original_text: 'old-card' });
    const newCard = makeHighlight(2, { original_text: 'new-card' });
    let resolveOldReview!: (result: SubmitReviewResult) => void;
    mockGetDue
      .mockResolvedValueOnce([oldCard])
      .mockResolvedValueOnce([newCard])
      .mockResolvedValueOnce([]);
    mockGetStats
      .mockResolvedValueOnce(makeStats(1))
      .mockResolvedValueOnce(makeStats(1))
      .mockResolvedValueOnce(makeStats(0));
    mockSubmitReview.mockReturnValueOnce(new Promise<SubmitReviewResult>((resolve) => {
      resolveOldReview = resolve;
    }));

    const first = render(<ReviewTab />);
    await screen.findByText(oldCard.original_text);
    flipAndRate(oldCard.original_text);
    first.unmount();

    render(<ReviewTab />);
    await screen.findByText(newCard.original_text);
    await act(async () => { resolveOldReview({ success: true }); });

    expect(screen.getByText(newCard.original_text)).toBeInTheDocument();
    expect(screen.queryByText('今日复习完成 🎉')).not.toBeInTheDocument();
    expect(mockGetDue).toHaveBeenCalledTimes(2);
    expect(mockSubmitReview).toHaveBeenCalledTimes(1);
  });

  it('剩余到期数兼容旧 pendingHighlights 字段', async () => {
    const card = makeHighlight(1);
    const legacyStats = { ...makeStats(0), dueHighlights: undefined, pendingHighlights: 1 };
    mockGetDue.mockResolvedValueOnce([card]).mockResolvedValueOnce([]);
    mockGetStats.mockResolvedValueOnce(legacyStats).mockResolvedValueOnce(makeStats(0));

    render(<ReviewTab />);
    await screen.findByText(card.original_text);
    expect(screen.getByText(/本次完成 0 · 剩余到期 1/)).toBeInTheDocument();
  });
});
