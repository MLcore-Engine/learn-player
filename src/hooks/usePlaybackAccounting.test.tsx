import { act, renderHook } from '@testing-library/react';
import { usePlaybackAccounting } from './usePlaybackAccounting';
import { ipcClient } from '../services/ipcClient';

jest.mock('../services/ipcClient', () => ({ ipcClient: {
  isAvailable: jest.fn(), getWatchTime: jest.fn(), recordPlayback: jest.fn(), flushPlayback: jest.fn()
} }));
const mockIpc = ipcClient as jest.Mocked<typeof ipcClient>;

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockIpc.isAvailable.mockReturnValue(true);
  mockIpc.getWatchTime.mockResolvedValue({ totalTime: 0, sessionTime: 0, lastPosition: 0 });
});
afterEach(() => jest.useRealTimers());

it('flushes an unacknowledged interval with the same id when the window closes', async () => {
  mockIpc.recordPlayback.mockResolvedValue({ success: false, error: 'temporary failure' });
  mockIpc.flushPlayback.mockReturnValue({ success: true, totalTime: 4, sessionTime: 4, lastPosition: 0 });
  const { result, unmount } = renderHook(usePlaybackAccounting);
  const media = document.createElement('audio');
  let paused = false;
  Object.defineProperty(media, 'paused', { get: () => paused });
  Object.defineProperty(media, 'readyState', { get: () => 4 });
  let detach = () => {};
  await act(async () => {
    detach = result.current.registerMedia(media, { mediaType: 'sentence', videoId: '/movie.mp4' });
    jest.advanceTimersByTime(4000);
    paused = true;
    media.dispatchEvent(new Event('pause'));
  });
  expect(mockIpc.recordPlayback).toHaveBeenCalledTimes(1);
  const event = mockIpc.recordPlayback.mock.calls[0][0][0];
  expect(event.endedAt - event.startedAt).toBe(4000);
  act(() => window.dispatchEvent(new Event('beforeunload')));
  expect(mockIpc.flushPlayback).toHaveBeenCalledWith([event]);
  expect(result.current.totalTime).toBe(4);
  detach();
  unmount();
});
