import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SummaryTab from './SummaryTab';
import { ipcClient } from '../../services/ipcClient';
import aiService from '../../services/aiService';
import type { Highlight } from '../../types/highlight';

jest.mock('../../services/ipcClient', () => ({
  ipcClient: {
    getHighlightsByDate: jest.fn(),
    exportLearningTodayPdf: jest.fn()
  }
}));
jest.mock('../../services/aiService', () => ({
  __esModule: true,
  default: { generateVocabularyStory: jest.fn() }
}));

const record = { id: 'h1', original_text: 'glimpse', explanation: '一瞥' } as Highlight;

describe('SummaryTab date-scoped records', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (ipcClient.getHighlightsByDate as jest.Mock).mockResolvedValue([record]);
    (ipcClient.exportLearningTodayPdf as jest.Mock).mockResolvedValue({ success: true, filePath: '/tmp/a.pdf' });
    (aiService.generateVocabularyStory as jest.Mock).mockResolvedValue('story');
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

  it('generates a story from the selected date words', async () => {
    render(<SummaryTab />);
    await screen.findByText('glimpse');
    fireEvent.click(screen.getByText('生成当日故事'));
    await waitFor(() => expect(aiService.generateVocabularyStory).toHaveBeenCalledWith(['glimpse']));
  });
});
