import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import StoryTab from './StoryTab';
import { ipcClient } from '../../services/ipcClient';
import {
  generateAudio,
  generateStoryText,
  listStories,
  loadAudioDataUrl,
  saveStory,
  updateStoryAudio
} from '../../services/storyService';
import type { GeneratedStoryText } from '../../services/storyService';
import type { Highlight } from '../../types/highlight';
import type { StoryRow } from '../../types/story';

const mockRegisterMedia = jest.fn(() => jest.fn());

jest.mock('../../contexts/AppContext', () => ({
  useVideo: () => ({ isLoaded: false, isPlaying: false, playerRef: { current: null } }),
  useTimeStats: () => ({ registerMedia: mockRegisterMedia })
}));
jest.mock('../../contexts/ListeningContext', () => ({
  useListening: () => ({ exitAll: jest.fn() })
}));
jest.mock('../../services/ipcClient', () => ({
  ipcClient: { getHighlightsByDate: jest.fn() }
}));
jest.mock('../../services/storyService', () => ({
  deleteStory: jest.fn(),
  downloadAudio: jest.fn(),
  downloadText: jest.fn(),
  generateAudio: jest.fn(),
  generateStoryText: jest.fn(),
  formatStoryCreatedDate: (value: string | null | undefined) => value ? value.slice(0, 10) : '日期未知',
  listStories: jest.fn(),
  loadAudioDataUrl: jest.fn(),
  saveStory: jest.fn(),
  updateStoryAudio: jest.fn()
}));

const mockGenerateText = generateStoryText as jest.MockedFunction<typeof generateStoryText>;
const mockGenerateAudio = generateAudio as jest.MockedFunction<typeof generateAudio>;
const mockListStories = listStories as jest.MockedFunction<typeof listStories>;
const mockLoadAudio = loadAudioDataUrl as jest.MockedFunction<typeof loadAudioDataUrl>;
const mockSaveStory = saveStory as jest.MockedFunction<typeof saveStory>;
const mockUpdateAudio = updateStoryAudio as jest.MockedFunction<typeof updateStoryAudio>;

const highlight = (overrides: Partial<Highlight> = {}): Highlight => ({
  id: 'h1', video_path: '/movie.mp4', video_title: 'Movie', start_time: 1, end_time: 2,
  original_text: 'glimpse', explanation: '一瞥', user_note: null, context_before: null,
  context_after: null, language: 'en', status: 'learning', ease: 2.5, interval: 0,
  repetitions: 0, next_review: null, last_review: null, query_count: 1,
  last_queried_at: null, created_at: '2026-12-19 08:00:00', updated_at: '2026-12-19 08:00:00',
  ...overrides
});

const oldStory = (overrides: Partial<StoryRow> = {}): StoryRow => ({
  id: 7,
  title: 'Old story',
  body_en: 'Old saved body.',
  body_zh: '旧正文。',
  vocab_words: ['old'],
  style: 'short_story',
  difficulty: 'B1',
  model: null,
  chat_model: null,
  voice: null,
  audio_path: '/stories/old.mp3',
  audio_size: 100,
  created_at: null,
  ...overrides
});

const generated: GeneratedStoryText = {
  title: 'New story',
  bodyEn: 'A **glimpse** of spring.',
  bodyZh: '春日一瞥。'
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
};

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

beforeEach(() => {
  jest.resetAllMocks();
  mockRegisterMedia.mockImplementation(() => jest.fn());
  (ipcClient.getHighlightsByDate as jest.Mock).mockResolvedValue([highlight()]);
  mockListStories.mockResolvedValue([oldStory()]);
  mockLoadAudio.mockResolvedValue('data:audio/mpeg;base64,audio');
  mockGenerateText.mockResolvedValue(generated);
  mockSaveStory.mockResolvedValue(8);
  mockGenerateAudio.mockResolvedValue({ success: true, filePath: '/stories/new.mp3', size: 123 });
  mockUpdateAudio.mockResolvedValue(undefined);
  jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => jest.restoreAllMocks());

it('loads only the selected date and renders legacy NULL creation dates as unknown', async () => {
  render(<StoryTab selectedDate="2026-12-19" active />);
  await waitFor(() => expect(ipcClient.getHighlightsByDate).toHaveBeenCalledWith('2026-12-19'));
  fireEvent.click(screen.getByLabelText('历史故事'));
  expect(await screen.findByText(/日期未知/)).toBeInTheDocument();
});

it('keeps the saved story body and ID when generating its replacement fails', async () => {
  render(<StoryTab selectedDate="2026-12-19" active />);
  fireEvent.click(screen.getByLabelText('历史故事'));
  fireEvent.click(await screen.findByText('Old story'));
  await screen.findByLabelText('故事音频');

  fireEvent.click(screen.getByLabelText('新建故事'));
  fireEvent.click(screen.getByRole('button', { name: '清空' }));
  fireEvent.click(await screen.findByRole('button', { name: 'glimpse' }));
  mockGenerateText.mockRejectedValueOnce(new Error('network failed'));
  fireEvent.click(screen.getByRole('button', { name: '生成故事文本' }));
  expect(await screen.findByText('network failed')).toBeInTheDocument();
  expect(mockSaveStory).not.toHaveBeenCalled();

  fireEvent.click(screen.getByLabelText('历史故事'));
  expect(screen.getByText('Old saved body.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '重新生成语音' }));
  await waitFor(() => expect(mockUpdateAudio).toHaveBeenCalledWith(
    7, '/stories/new.mp3', 123, 'boyinnansheng', 'stepaudio-2.5-tts'
  ));
  expect(screen.getByText('Old saved body.')).toBeInTheDocument();
});

it('guards duplicate generation clicks so a story is saved only once', async () => {
  const pending = deferred<GeneratedStoryText>();
  mockGenerateText.mockReturnValueOnce(pending.promise);
  render(<StoryTab selectedDate="2026-12-19" active />);
  fireEvent.click(await screen.findByRole('button', { name: 'glimpse' }));
  const button = screen.getByRole('button', { name: '生成故事文本' });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(mockGenerateText).toHaveBeenCalledTimes(1);

  await act(async () => {
    pending.resolve(generated);
    await flushMicrotasks();
  });
  await waitFor(() => expect(mockSaveStory).toHaveBeenCalledTimes(1));
  expect(await screen.findByText('New story')).toBeInTheDocument();
});

it('preserves an unfinished draft while the workspace is hidden', async () => {
  const { rerender } = render(<StoryTab selectedDate="2026-12-19" active />);
  fireEvent.click(await screen.findByRole('button', { name: 'glimpse' }));
  fireEvent.change(screen.getByLabelText('添加词句'), { target: { value: 'draft phrase' } });
  rerender(<StoryTab selectedDate="2026-12-19" active={false} />);
  rerender(<StoryTab selectedDate="2026-12-19" active />);
  expect(screen.getByLabelText('添加词句')).toHaveValue('draft phrase');
  expect(screen.getByText('已选 1 项')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '生成故事文本' })).toBeEnabled();
});

it('continues one generation while hidden and does not save again on return', async () => {
  const pending = deferred<GeneratedStoryText>();
  mockGenerateText.mockReturnValueOnce(pending.promise);
  const { rerender } = render(<StoryTab selectedDate="2026-12-19" active />);
  fireEvent.click(await screen.findByRole('button', { name: 'glimpse' }));
  fireEvent.click(screen.getByRole('button', { name: '生成故事文本' }));
  rerender(<StoryTab selectedDate="2026-12-19" active={false} />);
  await act(async () => {
    pending.resolve(generated);
    await flushMicrotasks();
  });
  await waitFor(() => expect(mockSaveStory).toHaveBeenCalledTimes(1));
  rerender(<StoryTab selectedDate="2026-12-19" active />);
  await waitFor(() => expect(mockListStories.mock.calls.length).toBeGreaterThan(1));
  expect(mockGenerateText).toHaveBeenCalledTimes(1);
  expect(mockSaveStory).toHaveBeenCalledTimes(1);
  expect(screen.getByText('New story')).toBeInTheDocument();
});

it('invalidates an old generation on unmount before it can save', async () => {
  const pending = deferred<GeneratedStoryText>();
  mockGenerateText.mockReturnValueOnce(pending.promise);
  const { unmount } = render(<StoryTab selectedDate="2026-12-19" active />);
  fireEvent.click(await screen.findByRole('button', { name: 'glimpse' }));
  fireEvent.click(screen.getByRole('button', { name: '生成故事文本' }));
  unmount();
  await act(async () => {
    pending.resolve(generated);
    await flushMicrotasks();
  });
  expect(mockSaveStory).not.toHaveBeenCalled();
});

it('pauses audio while hidden and preserves the reading state when active again', async () => {
  const { rerender } = render(<StoryTab selectedDate="2026-12-19" active />);
  fireEvent.click(screen.getByLabelText('历史故事'));
  fireEvent.click(await screen.findByText('Old story'));
  const audio = await screen.findByLabelText('故事音频') as HTMLAudioElement;
  fireEvent.click(screen.getByRole('button', { name: '盲听' }));
  expect(screen.queryByText('Old saved body.')).not.toBeInTheDocument();
  const pause = jest.spyOn(audio, 'pause');
  const loads = mockListStories.mock.calls.length;

  rerender(<StoryTab selectedDate="2026-12-19" active={false} />);
  expect(pause).toHaveBeenCalled();
  rerender(<StoryTab selectedDate="2026-12-19" active />);
  await waitFor(() => expect(mockListStories.mock.calls.length).toBeGreaterThan(loads));
  expect(screen.queryByText('Old saved body.')).not.toBeInTheDocument();
  expect(screen.getByLabelText('故事音频')).toHaveAttribute('src', 'data:audio/mpeg;base64,audio');
});

it('applies a daily-review preselection without replacing the full creation flow', async () => {
  render(
    <StoryTab
      selectedDate="2026-12-19"
      active
      preselection={{ date: '2026-12-19', words: ['glimpse', 'detailed'] }}
    />
  );
  expect(await screen.findByText('已选 2 项')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '生成故事文本' })).toBeEnabled();
  expect(screen.getByLabelText('历史故事')).toBeInTheDocument();
});

it('ignores a stale history response after returning to the workspace', async () => {
  const first = deferred<StoryRow[]>();
  const second = deferred<StoryRow[]>();
  mockListStories.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const { rerender } = render(<StoryTab selectedDate="2026-12-19" active />);
  await waitFor(() => expect(mockListStories).toHaveBeenCalledTimes(1));
  rerender(<StoryTab selectedDate="2026-12-19" active={false} />);
  rerender(<StoryTab selectedDate="2026-12-19" active />);
  await waitFor(() => expect(mockListStories).toHaveBeenCalledTimes(2));

  await act(async () => {
    second.resolve([oldStory({ id: 8, title: 'Fresh story' })]);
    await flushMicrotasks();
  });
  fireEvent.click(screen.getByLabelText('历史故事'));
  expect(await screen.findByText('Fresh story')).toBeInTheDocument();
  await act(async () => {
    first.resolve([oldStory()]);
    await flushMicrotasks();
  });
  expect(screen.getByText('Fresh story')).toBeInTheDocument();
  expect(screen.queryByText('Old story')).not.toBeInTheDocument();
});
