import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SummaryTab from './SummaryTab';
import { ipcClient } from '../../services/ipcClient';
import type { Highlight } from '../../types/highlight';

jest.mock('../../services/ipcClient', () => ({
  ipcClient: {
    getHighlightsByDate: jest.fn(),
    getDailyLearningStats: jest.fn(),
    exportLearningTodayPdf: jest.fn()
  }
}));
jest.mock('./StoryTab', () => ({
  __esModule: true,
  default: ({ selectedDate, preselection, active }: {
    selectedDate?: string;
    preselection?: { date: string; words: string[] } | null;
    active?: boolean;
  }) => (
    <div data-testid="story-tab" data-date={selectedDate} data-active={String(Boolean(active))}>
      故事创作与历史
      {preselection && <span>{preselection.words.join(',')}</span>}
    </div>
  )
}));

const record = { id: 'h1', original_text: 'glimpse', explanation: '一瞥' } as Highlight;

describe('SummaryTab date-scoped records', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (ipcClient.getHighlightsByDate as jest.Mock).mockResolvedValue([record]);
    (ipcClient.getDailyLearningStats as jest.Mock).mockResolvedValue([{ date: '2026-12-19', count: 1, reviewed: 0, seconds: 0, clips: 0 }]);
    (ipcClient.exportLearningTodayPdf as jest.Mock).mockResolvedValue({ success: true, filePath: '/tmp/a.pdf' });
    jest.spyOn(window, 'alert').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('loads and exports the selected date', async () => {
    render(<SummaryTab />);
    await screen.findByText('glimpse');
    const input = screen.getByLabelText('学习日期');
    fireEvent.change(input, { target: { value: '2026-12-01' } });
    await waitFor(() => expect(ipcClient.getHighlightsByDate).toHaveBeenCalledWith('2026-12-01'));
    await waitFor(() => expect((screen.getByText('导出 PDF') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByText('导出 PDF'));
    await waitFor(() => expect(ipcClient.exportLearningTodayPdf).toHaveBeenCalledWith(expect.objectContaining({
      title: '学习记录 2026-12-01', suggestedName: 'learning-2026-12-01.pdf'
    })));
  });

  it('keeps the story workspace mounted across summary subpages', async () => {
    render(<SummaryTab />);
    await screen.findByText('glimpse');
    const story = screen.getByTestId('story-tab');
    expect(story).not.toBeVisible();
    fireEvent.click(screen.getByLabelText('故事练习'));
    expect(story).toBeVisible();
    expect(story).toHaveAttribute('data-active', 'true');
    fireEvent.click(screen.getByLabelText('每日回顾'));
    expect(screen.getByTestId('story-tab')).toBe(story);
    expect(story).not.toBeVisible();
    expect(story).toHaveAttribute('data-active', 'false');
    fireEvent.click(screen.getByLabelText('故事练习'));
    expect(screen.getByTestId('story-tab')).toBe(story);
    expect(story).toBeVisible();
  });

  it('opens the full story flow with the selected date and preselects its records', async () => {
    render(<SummaryTab />);
    await screen.findByText('glimpse');
    fireEvent.change(screen.getByLabelText('学习日期'), { target: { value: '2026-12-01' } });
    await waitFor(() => expect(ipcClient.getHighlightsByDate).toHaveBeenCalledWith('2026-12-01'));
    fireEvent.click(await screen.findByRole('button', { name: '用当日词句创作故事' }));
    const story = screen.getByTestId('story-tab');
    expect(story).toBeVisible();
    expect(story).toHaveAttribute('data-date', '2026-12-01');
    expect(story).toHaveTextContent('glimpse');
  });

  it('refreshes the selected date when the top-level summary becomes visible again', async () => {
    const { rerender } = render(<SummaryTab active />);
    await screen.findByText('glimpse');
    const calls = (ipcClient.getHighlightsByDate as jest.Mock).mock.calls.length;
    rerender(<SummaryTab active={false} />);
    rerender(<SummaryTab active />);
    await waitFor(() => expect((ipcClient.getHighlightsByDate as jest.Mock).mock.calls.length).toBeGreaterThan(calls));
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  });
});
