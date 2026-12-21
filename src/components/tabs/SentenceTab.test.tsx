import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SentenceTab from './SentenceTab';
import type { SentenceStudy } from '../../hooks/useSentenceStudy';
import type { SentenceClip } from '../../types/sentence';
import dictionaryService from '../../utils/dictionaryService';
import aiService from '../../services/aiService';
import { createHighlight, findCachedExplanation, saveExplanationCache } from '../../services/highlightService';
import { EXPLANATION_PROMPT_VERSION } from '../../types/ai';
import { ipcClient } from '../../services/ipcClient';

const mockRegisterMedia = jest.fn(() => jest.fn());
const mockGetExplanation = aiService.getExplanation as jest.Mock;
const mockFindCachedExplanation = findCachedExplanation as jest.Mock;
const mockSaveExplanationCache = saveExplanationCache as jest.Mock;
const mockCreateHighlight = createHighlight as jest.Mock;

jest.mock('../../contexts/AppContext', () => ({
  useVideo: () => ({ videoPath: null, isLoaded: false, isPlaying: false, playerRef: { current: null } }),
  useTimeStats: () => ({ registerMedia: mockRegisterMedia })
}));
jest.mock('../../contexts/ListeningContext', () => ({ useListening: () => ({ mode: 'off', aPoint: null, bPoint: null, autoPause: false, loopCount: 0, loopsDone: 0, exitAll: jest.fn() }) }));
jest.mock('../../contexts/SubtitleContext', () => ({ useSubtitles: () => ({ subtitles: [] }) }));
jest.mock('../../utils/dictionaryService', () => ({
  __esModule: true,
  default: { lookup: jest.fn() },
  formatDictionaryResult: () => '**Hello** 你好'
}));
jest.mock('../../services/aiService', () => ({
  __esModule: true,
  default: {
    getConfiguredModel: () => 'step-5',
    getApiConfig: jest.fn(async () => ({ model: 'step-5' })),
    getExplanation: jest.fn()
  }
}));
jest.mock('../../services/highlightService', () => ({
  createHighlight: jest.fn(),
  findCachedExplanation: jest.fn(),
  saveExplanationCache: jest.fn()
}));

const makeStudy = (clip: SentenceClip): SentenceStudy => {
  const sentence = { id: 'saved', videoPath: clip.videoPath, start: clip.start, end: clip.end, text: clip.text, savedAt: '2026-12-18' };
  return {
    clip, busy: null, error: '', saved: [sentence], isSaved: true,
    savedLoading: false, savedError: '', capture: jest.fn(), save: jest.fn(),
    openSaved: jest.fn(), loadSaved: jest.fn(), editText: jest.fn(), adjustClip: jest.fn()
  };
};

beforeEach(() => {
  jest.clearAllMocks();
  (dictionaryService.lookup as jest.Mock).mockResolvedValue({ word: 'Hello' });
  (aiService.getApiConfig as jest.Mock).mockResolvedValue({ model: 'step-5' });
  mockGetExplanation.mockResolvedValue('**bank** 银行（当前句义）');
  mockFindCachedExplanation.mockResolvedValue(null);
  mockSaveExplanationCache.mockResolvedValue({ success: true, cacheKey: 'key' });
  mockCreateHighlight.mockResolvedValue({ success: true, id: 'highlight' });
});

it('plays a saved clip and keeps local dictionary lookup outside the AI cache', async () => {
  const clip = { videoPath: '/movie.mp4', start: 1, end: 2, text: 'Hello there.', audioBase64: 'stored-audio' };
  const study = makeStudy(clip);
  render(<SentenceTab study={study} onCapture={jest.fn()} />);

  const audio = screen.getByLabelText('单句原声播放器') as HTMLAudioElement;
  expect(audio.src).toBe('data:audio/mpeg;base64,stored-audio');
  expect(audio.loop).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '循环播放' }));
  expect(audio.loop).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '补尾音 0.5s' }));
  expect(study.adjustClip).toHaveBeenCalledWith(0, 0.5);
  fireEvent.click(screen.getByRole('button', { name: '视频精听控制 · A/B' }));
  expect(screen.getByRole('button', { name: '设置 A 点' })).toBeDisabled();

  fireEvent.click(screen.getByRole('button', { name: 'Hello' }));
  expect(await screen.findByText('你好', { exact: false })).toBeInTheDocument();
  expect(mockFindCachedExplanation).not.toHaveBeenCalled();
  expect(mockSaveExplanationCache).not.toHaveBeenCalled();
  expect(audio.src).toBe('data:audio/mpeg;base64,stored-audio');
  expect(screen.getByRole('button', { name: '已收藏句子' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /Hello there\./ }));
  expect(study.openSaved).toHaveBeenCalledWith(study.saved[0]);
});

it('saves a local dictionary definition as a learning record, never as an AI cache entry', async () => {
  const clip = { videoPath: '/movie.mp4', start: 1, end: 2, text: 'Hello there.', audioBase64: 'stored-audio' };
  render(<SentenceTab study={makeStudy(clip)} onCapture={jest.fn()} />);

  fireEvent.click(screen.getByRole('button', { name: 'Hello' }));
  await screen.findByText('你好', { exact: false });
  fireEvent.click(screen.getByRole('button', { name: '保存生词' }));

  await waitFor(() => expect(mockCreateHighlight).toHaveBeenCalledWith(expect.objectContaining({
    video_path: '/movie.mp4', original_text: 'Hello', explanation: '**Hello** 你好', language: 'zh'
  })));
  expect(mockSaveExplanationCache).not.toHaveBeenCalled();
  expect(mockFindCachedExplanation).not.toHaveBeenCalled();
});

it('uses the current clip sentence as context and saves a learning record only on request', async () => {
  const clip = { videoPath: '/movie.mp4', start: 10, end: 14, text: 'The bank was closed.', audioBase64: 'stored-audio' };
  render(<SentenceTab study={makeStudy(clip)} onCapture={jest.fn()} />);

  fireEvent.click(screen.getByRole('button', { name: 'bank' }));
  await screen.findByText('你好', { exact: false });
  fireEvent.click(screen.getByRole('button', { name: 'AI 解释' }));

  expect(await screen.findByText('银行（当前句义）', { exact: false })).toBeInTheDocument();
  const identity = {
    context: { sentence: clip.text, before: '', after: '' },
    language: 'zh', model: 'step-5', promptVersion: EXPLANATION_PROMPT_VERSION,
    origin: 'ai', lookupKind: 'word'
  };
  expect(mockFindCachedExplanation).toHaveBeenCalledWith(clip.videoPath, 'bank', identity);
  expect(mockGetExplanation).toHaveBeenCalledWith('bank', expect.objectContaining({
    context: identity.context, lookupKind: 'word', currentTime: clip.start, model: 'step-5'
  }));
  expect(mockSaveExplanationCache).toHaveBeenCalledTimes(1);
  expect(mockSaveExplanationCache).toHaveBeenCalledWith(expect.objectContaining({ recordLearning: false }));
  fireEvent.click(screen.getByRole('button', { name: '保存生词' }));
  expect(await screen.findByRole('button', { name: '已保存' })).toBeDisabled();
  expect(mockSaveExplanationCache).toHaveBeenCalledTimes(2);
});

it('reuses a cached AI sentence without calling the model and does not double-count on Save', async () => {
  const clip = { videoPath: '/movie.mp4', start: 10, end: 14, text: 'The bank was closed.', audioBase64: 'stored-audio' };
  mockFindCachedExplanation.mockResolvedValue('**缓存讲解**');
  render(<SentenceTab study={makeStudy(clip)} onCapture={jest.fn()} />);

  fireEvent.click(screen.getByRole('button', { name: 'AI 解释整句' }));
  expect(await screen.findByText('缓存讲解', { exact: false })).toBeInTheDocument();

  expect(mockGetExplanation).not.toHaveBeenCalled();
  expect(mockFindCachedExplanation).toHaveBeenCalledWith(clip.videoPath, clip.text, expect.objectContaining({
    context: { sentence: clip.text, before: '', after: '' }, lookupKind: 'sentence', origin: 'ai'
  }));
  expect(mockSaveExplanationCache).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '保存解释' }));
  expect(await screen.findByRole('button', { name: '已保存' })).toBeDisabled();
  expect(mockSaveExplanationCache).toHaveBeenCalledTimes(1);
  expect(mockCreateHighlight).not.toHaveBeenCalled();
});

it('hides the saved transcript during dictation and persists the graded attempt offline', async () => {
  const clip = { videoPath: '/movie.mp4', start: 1, end: 4, text: 'I should have told you about it.', audioBase64: 'stored-audio' };
  const mode = jest.fn();
  const saveAttempt = jest.spyOn(ipcClient, 'saveDictationAttempt').mockResolvedValue({ success: true });
  const study = makeStudy(clip);
  render(<SentenceTab study={study} onCapture={jest.fn()} onDictationModeChange={mode} />);
  fireEvent.click(screen.getByRole('button', { name: '开始盲听 / 听写' }));
  expect(mode).toHaveBeenLastCalledWith(true);
  expect(screen.queryByRole('button', { name: 'have' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /I should have told you about it/ })).not.toBeInTheDocument();
  const audio = screen.getByLabelText('单句原声播放器');
  fireEvent.play(audio);
  fireEvent.play(audio);
  fireEvent.change(screen.getByLabelText('听写答案'), { target: { value: 'I should told you about it.' } });
  fireEvent.click(screen.getByRole('button', { name: '提交判分' }));
  expect(await screen.findByTestId('dictation-score')).toHaveTextContent('85.7%');
  await waitFor(() => expect(saveAttempt).toHaveBeenCalledWith(expect.objectContaining({
    referenceText: clip.text, answerText: 'I should told you about it.',
    attemptNumber: 1, attemptKind: 'first', accuracy: 85.7, referenceCount: 7, correctCount: 6, replayCount: 1
  })));
  await waitFor(() => expect(screen.getByRole('button', { name: '退出听写' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: '退出听写' }));
  expect(mode).toHaveBeenLastCalledWith(false);
  expect(screen.getByRole('button', { name: 'have' })).toBeInTheDocument();
  saveAttempt.mockRestore();
});
