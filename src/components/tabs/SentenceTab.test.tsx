import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import SentenceTab from './SentenceTab';
import type { SentenceStudy } from '../../hooks/useSentenceStudy';
import dictionaryService from '../../utils/dictionaryService';

const mockRegisterMedia = jest.fn(() => jest.fn());

jest.mock('../../contexts/AppContext', () => ({
  useVideo: () => ({ videoPath: null, isLoaded: false, isPlaying: false, playerRef: { current: null } }),
  useTimeStats: () => ({ registerMedia: mockRegisterMedia })
}));
jest.mock('../../contexts/ListeningContext', () => ({ useListening: () => ({ mode: 'off', aPoint: null, bPoint: null, autoPause: false, loopCount: 0, loopsDone: 0, exitAll: jest.fn() }) }));
jest.mock('../../utils/dictionaryService', () => ({
  __esModule: true,
  default: { lookup: jest.fn() },
  formatDictionaryResult: () => '**Hello** 你好'
}));
jest.mock('../../services/aiService', () => ({ __esModule: true, default: { getExplanation: jest.fn() } }));

it('plays a saved clip with its own loop setting and supports word lookup without a video', async () => {
  const clip = { videoPath: '/movie.mp4', start: 1, end: 2, text: 'Hello there.', audioBase64: 'stored-audio' };
  const sentence = { id: 'saved', videoPath: clip.videoPath, start: clip.start, end: clip.end, text: clip.text, savedAt: '2026-12-18' };
  const study: SentenceStudy = {
    clip, busy: null, error: '', saved: [sentence], isSaved: true,
    savedLoading: false, savedError: '', capture: jest.fn(), save: jest.fn(),
    openSaved: jest.fn(), loadSaved: jest.fn(), editText: jest.fn(), adjustClip: jest.fn()
  };
  (dictionaryService.lookup as jest.Mock).mockResolvedValue({ word: 'Hello' });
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
  expect(audio.src).toBe('data:audio/mpeg;base64,stored-audio');
  expect(screen.getByRole('button', { name: '已收藏句子' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /Hello there\./ }));
  expect(study.openSaved).toHaveBeenCalledWith(sentence);
});
