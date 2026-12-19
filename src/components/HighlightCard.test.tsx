import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import HighlightCard from './HighlightCard';
import { ipcClient } from '../services/ipcClient';
import type { Highlight } from '../types/highlight';

const mockPlayer = { pause: jest.fn(), play: jest.fn(), currentTime: jest.fn() };
const mockPlayerRef = { current: mockPlayer };
const mockExitAll = jest.fn();
const mockRegisterMedia = jest.fn(() => jest.fn());
let mockIsPlaying = false;

jest.mock('../contexts/AppContext', () => ({
  useVideo: () => ({ videoPath: '/videos/B.mp4', isLoaded: true, isPlaying: mockIsPlaying, playerRef: mockPlayerRef }),
  useTimeStats: () => ({ registerMedia: mockRegisterMedia })
}));
jest.mock('../contexts/ListeningContext', () => ({ useListening: () => ({ exitAll: mockExitAll }) }));
jest.mock('../services/ipcClient', () => ({
  ipcClient: { readSentenceAudio: jest.fn(), extractSentenceAudio: jest.fn(), selectVideo: jest.fn() }
}));

const mockRead = ipcClient.readSentenceAudio as jest.MockedFunction<typeof ipcClient.readSentenceAudio>;
const mockExtract = ipcClient.extractSentenceAudio as jest.MockedFunction<typeof ipcClient.extractSentenceAudio>;
const mockSelect = ipcClient.selectVideo as jest.MockedFunction<typeof ipcClient.selectVideo>;
const highlight = (overrides: Partial<Highlight> = {}): Highlight => ({
  id: 'clip', video_path: '/videos/A.mp4', video_title: 'A', start_time: 10, end_time: 12,
  original_text: 'I learned English.', explanation: null, user_note: null, context_before: null, context_after: null,
  language: 'zh', status: 'learning', ease: 2.5, interval: 0, repetitions: 0, next_review: null, last_review: null,
  query_count: 1, last_queried_at: null, created_at: '2026-12-18', updated_at: '2026-12-18', ...overrides
});
const audio = () => screen.getByLabelText('卡片原声播放器') as HTMLAudioElement;

beforeEach(() => {
  jest.resetAllMocks();
  mockRegisterMedia.mockImplementation(() => jest.fn());
  mockIsPlaying = false;
  mockRead.mockResolvedValue({ success: true, audioBase64: 'stored-audio' });
  mockExtract.mockResolvedValue({ success: true, audioBase64: 'source-audio', start: 10, end: 12.5 });
  mockSelect.mockResolvedValue({ success: true, path: '/relocated/A.mp4', error: null });
  jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

it('保留普通单词卡并从正确的源视频独立播放语境', async () => {
  const record = highlight({ original_text: 'learn', explanation: '学习' });
  render(<HighlightCard highlight={record} />);
  expect(screen.getByText('learn')).toBeInTheDocument();
  expect(mockExtract).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '翻面查看答案' }));
  expect(screen.getByText('学习')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '播放原声片段' }));
  await waitFor(() => expect(audio().src).toContain('source-audio'));
  expect(mockExtract).toHaveBeenCalledWith({ videoPath: '/videos/A.mp4', start: 10, end: 12, completeSentence: true });
  expect(mockPlayer.currentTime).not.toHaveBeenCalled();
  expect(mockPlayer.play).not.toHaveBeenCalled();
});

it('收藏原声优先于源视频，正面隐藏答案，可循环变速并翻面评分', async () => {
  const record = highlight({ has_sentence_audio: 1 });
  const onReviewed = jest.fn();
  render(<HighlightCard highlight={record} onReviewed={onReviewed} />);
  await waitFor(() => expect(audio().src).toContain('stored-audio'));
  expect(mockRead).toHaveBeenCalledWith(record.id);
  expect(mockExtract).not.toHaveBeenCalled();
  expect(screen.queryByText(record.original_text)).not.toBeInTheDocument();
  fireEvent.play(audio());
  expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
  expect(mockExitAll).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText('原声播放速度'), { target: { value: '1.25' } });
  expect(audio().playbackRate).toBe(1.25);
  fireEvent.click(screen.getByRole('button', { name: '循环播放' }));
  expect(audio().loop).toBe(false);
  expect(screen.queryByText(record.original_text)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '翻面查看原文' }));
  expect(screen.getByText(record.original_text)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '完全没听懂' }));
  expect(onReviewed).toHaveBeenCalledWith(0);
});

it('缺失收藏原声时只从卡片来源提取，失败后可重新定位源视频', async () => {
  mockRead.mockResolvedValue({ success: false, error: '音频不存在' });
  mockExtract.mockResolvedValueOnce({ success: false, error: '视频已移动' }).mockResolvedValueOnce({ success: true, audioBase64: 'relocated', start: 10, end: 12.5 });
  const record = highlight({ has_sentence_audio: true });
  const { unmount } = render(<HighlightCard highlight={record} />);
  expect(await screen.findByText(/视频已移动/)).toBeInTheDocument();
  expect(mockExtract).toHaveBeenNthCalledWith(1, { videoPath: '/videos/A.mp4', start: 10, end: 12, completeSentence: true });
  fireEvent.click(screen.getByRole('button', { name: '重新选择源视频' }));
  await waitFor(() => expect(audio().src).toContain('relocated'));
  expect(mockExtract).toHaveBeenNthCalledWith(2, { videoPath: '/relocated/A.mp4', start: 10, end: 12, completeSentence: true });
  expect(mockPlayer.currentTime).not.toHaveBeenCalled();
  const pause = jest.spyOn(audio(), 'pause');
  unmount();
  expect(pause).toHaveBeenCalled();
});

it('主视频恢复播放时暂停原声且提交期间禁止评分', async () => {
  const record = highlight({ has_sentence_audio: true });
  const { rerender } = render(<HighlightCard highlight={record} />);
  await waitFor(() => expect(audio().src).toContain('stored-audio'));
  const pause = jest.spyOn(audio(), 'pause');
  mockIsPlaying = true;
  rerender(<HighlightCard highlight={record} />);
  expect(pause).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '翻面查看原文' }));
  rerender(<HighlightCard highlight={record} disabled />);
  expect(screen.getByRole('button', { name: '一遍听懂' })).toBeDisabled();
});
