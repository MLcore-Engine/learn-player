import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { SubtitleCue } from '../hooks/useSubtitle';

const mockUseVideo = jest.fn();
const mockUseSubtitles = jest.fn();
const mockRecognize = jest.fn();

jest.mock('../contexts/AppContext', () => ({ useVideo: () => mockUseVideo() }));
jest.mock('../contexts/SubtitleContext', () => ({ useSubtitles: () => mockUseSubtitles() }));
jest.mock('../utils/ocr', () => ({ recognizeSubtitleFromVideo: (...args: unknown[]) => mockRecognize(...args) }));

import SubtitleOCR from './SubtitleOCR';

const makeVideo = (): HTMLVideoElement => {
  const video = document.createElement('video');
  video.currentTime = 12.5;
  Object.defineProperty(video, 'videoWidth', { configurable: true, value: 1920 });
  Object.defineProperty(video, 'videoHeight', { configurable: true, value: 1080 });
  Object.defineProperty(video, 'pause', { configurable: true, value: jest.fn() });
  return video;
};

const setup = (subtitles: SubtitleCue[] = [], videoPath = '/v/movie.mp4') => {
  const video = makeVideo();
  const pause = jest.fn();
  const onRecognize = jest.fn();
  mockUseVideo.mockReturnValue({
    duration: 100,
    isLoaded: true,
    videoPath,
    playerRef: { current: { pause } },
    videoRef: { current: video }
  });
  mockUseSubtitles.mockReturnValue({ subtitles });
  const view = render(<SubtitleOCR videoRef={{ current: video }} onRecognize={onRecognize} hasExternalSubtitles={subtitles.length > 0} />);
  return { video, pause, onRecognize, ...view };
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  mockRecognize.mockResolvedValue('frame text');
});

afterEach(() => {
  jest.useRealTimers();
});

it('extracts the current cue directly, pauses, and never calls OCR', () => {
  const { video, pause, onRecognize } = setup([{ start: 10, end: 15, text: 'Direct cue text' }]);

  fireEvent.click(screen.getByRole('button', { name: '提取字幕' }));

  expect(pause).toHaveBeenCalledTimes(1);
  expect(video.pause).toHaveBeenCalledTimes(1);
  expect(onRecognize).toHaveBeenCalledWith({ status: 'success', text: 'Direct cue text', startTime: 10 });
  expect(mockRecognize).not.toHaveBeenCalled();
});

it('falls back to frame OCR when no cue covers the paused position', async () => {
  const { video, onRecognize } = setup([{ start: 0, end: 2, text: 'Earlier cue' }]);

  fireEvent.click(screen.getByRole('button', { name: '提取字幕' }));
  expect(onRecognize).toHaveBeenCalledWith({ status: 'loading' });
  expect(mockRecognize).not.toHaveBeenCalled();

  await act(async () => {
    jest.advanceTimersByTime(200);
    await Promise.resolve();
  });

  expect(mockRecognize).toHaveBeenCalledWith(video, 12.5);
  expect(onRecognize).toHaveBeenLastCalledWith({ status: 'success', text: 'frame text', startTime: 12.5 });
});

it('does not start duplicate OCR requests while one is in flight', async () => {
  setup();
  const button = screen.getByRole('button', { name: '识别字幕' });

  fireEvent.click(button);
  fireEvent.click(button);
  await act(async () => {
    jest.advanceTimersByTime(200);
    await Promise.resolve();
  });

  expect(mockRecognize).toHaveBeenCalledTimes(1);
});

it('discards an OCR result if the user seeks while recognition is pending', async () => {
  let resolveOcr!: (text: string) => void;
  mockRecognize.mockReturnValue(new Promise<string>(resolve => { resolveOcr = resolve; }));
  const { video, onRecognize } = setup();

  fireEvent.click(screen.getByRole('button', { name: '识别字幕' }));
  await act(async () => {
    jest.advanceTimersByTime(200);
    await Promise.resolve();
  });
  expect(mockRecognize).toHaveBeenCalledTimes(1);

  video.currentTime = 30;
  await act(async () => {
    resolveOcr('stale frame');
    await Promise.resolve();
  });

  expect(onRecognize).toHaveBeenLastCalledWith({
    status: 'error',
    error: '播放位置已变化，识别结果已丢弃'
  });
  expect(onRecognize).not.toHaveBeenCalledWith(expect.objectContaining({ status: 'success', text: 'stale frame' }));
});

it('invalidates pending recognition when the video source changes', async () => {
  let resolveOcr!: (text: string) => void;
  mockRecognize.mockReturnValue(new Promise<string>(resolve => { resolveOcr = resolve; }));
  const { video, onRecognize, rerender } = setup();

  fireEvent.click(screen.getByRole('button', { name: '识别字幕' }));
  await act(async () => {
    jest.advanceTimersByTime(200);
    await Promise.resolve();
  });

  mockUseVideo.mockReturnValue({
    duration: 100,
    isLoaded: true,
    videoPath: '/v/other.mp4',
    playerRef: { current: { pause: jest.fn() } },
    videoRef: { current: video }
  });
  rerender(<SubtitleOCR videoRef={{ current: video }} onRecognize={onRecognize} />);
  expect(onRecognize).toHaveBeenLastCalledWith({ status: 'error', error: '视频已切换，请重新提取字幕' });

  await act(async () => {
    resolveOcr('old video');
    await Promise.resolve();
  });
  expect(onRecognize).not.toHaveBeenCalledWith(expect.objectContaining({ status: 'success', text: 'old video' }));
});
