import { act, renderHook } from '@testing-library/react';
import { DEFAULT_LIVE_SETTINGS } from '../types/live';
import { ipcClient } from '../services/ipcClient';
import { useLiveSnapshot } from './useLiveSnapshot';

const mockPlayer = {
  currentTime: jest.fn(() => 2.5),
  pause: jest.fn(),
  duration: jest.fn(() => 60),
  paused: jest.fn(() => false),
  ended: jest.fn(() => false),
  playbackRate: jest.fn(() => 1),
  currentSrc: jest.fn(() => 'http://127.0.0.1:6459/video?token=abc')
};
const mockPublish = jest.fn();
let mockSelectedText = 'world';
let mockExplanation = 'Answer';

jest.mock('../contexts/AppContext', () => ({
  useVideo: () => ({ playerRef: { current: mockPlayer }, videoRef: { current: null } }),
  useAI: () => ({ selectedText: mockSelectedText, explanation: mockExplanation, loading: false }),
  useTimeStats: () => ({ totalTime: 3600, sessionTime: 120 })
}));
jest.mock('../contexts/SubtitleContext', () => ({
  useSubtitles: () => ({ rawSubtitles: [{ start: 2, end: 4, text: 'Hello world\n你好世界' }] })
}));
jest.mock('../services/ipcClient', () => ({
  ipcClient: {
    isAvailable: jest.fn(() => true),
    publishLiveSnapshot: (snapshot: unknown) => mockPublish(snapshot),
    getDailyLearningStats: jest.fn(async () => [{ date: '2026-01-02', count: 4, reviewed: 0, seconds: 0, clips: 0 }])
  }
}));

const desktop = {
  settings: DEFAULT_LIVE_SETTINGS,
  outputOpen: false,
  portrait: false,
  dictationActive: false
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockPlayer.currentTime.mockReturnValue(2.5);
  mockPlayer.duration.mockReturnValue(60);
  mockPlayer.paused.mockReturnValue(false);
  mockPlayer.ended.mockReturnValue(false);
  mockPlayer.playbackRate.mockReturnValue(1);
  mockPlayer.currentSrc.mockReturnValue('http://127.0.0.1:6459/video?token=abc');
  jest.mocked(ipcClient.isAvailable).mockReturnValue(true);
  jest.mocked(ipcClient.getDailyLearningStats).mockResolvedValue([{ date: '2026-01-02', count: 4, reviewed: 0, seconds: 0, clips: 0 }]);
  mockSelectedText = 'world';
  mockExplanation = 'Answer';
});

afterEach(() => { jest.useRealTimers(); });

it('does not publish or update desktop snapshots when output is closed', () => {
  const { result } = renderHook(props => useLiveSnapshot(props), { initialProps: desktop });
  act(() => { jest.advanceTimersByTime(1000); });
  expect(mockPublish).not.toHaveBeenCalled();
  expect(result.current.english).toBe('');
});

it('samples the real current raw cue and publishes bounded snapshots only while open', async () => {
  const { result, rerender } = renderHook(props => useLiveSnapshot(props), { initialProps: desktop });
  rerender({ ...desktop, portrait: true });
  act(() => { jest.advanceTimersByTime(260); });
  expect(result.current).toMatchObject({
    english: 'Hello world', translation: '你好世界', position: 2.5,
    selectedText: 'world', explanation: 'Answer', mediaUrl: mockPlayer.currentSrc()
  });
  expect(mockPublish).not.toHaveBeenCalled();

  rerender({ ...desktop, outputOpen: true });
  act(() => { jest.advanceTimersByTime(260); });
  expect(mockPublish).toHaveBeenCalled();
  expect(mockPublish.mock.calls.length).toBeLessThanOrEqual(2);
  await act(async () => { await Promise.resolve(); });
  expect(ipcClient.getDailyLearningStats).toHaveBeenCalled();

  rerender({ ...desktop, outputOpen: true, settings: { ...DEFAULT_LIVE_SETTINGS, privacy: true } });
  act(() => { jest.advanceTimersByTime(260); });
  expect(mockPublish.mock.calls[mockPublish.mock.calls.length - 1]?.[0]).toMatchObject({
    hidden: true, mediaUrl: null, english: '', translation: '', selectedText: '', explanation: ''
  });
});

it('hides answers and video during dictation without stopping or resetting the player', () => {
  const { result, rerender } = renderHook(props => useLiveSnapshot(props), { initialProps: desktop });
  rerender({ ...desktop, portrait: true, dictationActive: true });
  act(() => { jest.advanceTimersByTime(260); });
  expect(result.current).toMatchObject({ hidden: true, mediaUrl: null, english: '', explanation: '' });
  expect(mockPlayer.pause).not.toHaveBeenCalled();
  expect(mockPlayer.currentTime).toHaveBeenCalled();
});
