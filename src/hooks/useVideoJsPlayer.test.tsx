import { act, renderHook, waitFor } from '@testing-library/react';
import type { PrepareVideoResult } from '../types/ipc';
import { ipcClient } from '../services/ipcClient';
import useVideoJsPlayer from './useVideoJsPlayer';

let mockMetadata: (() => void) | undefined;
const mockPlayer = {
  on: jest.fn(), off: jest.fn(), volume: jest.fn(), tech: jest.fn(),
  one: jest.fn(), src: jest.fn(), play: jest.fn(), pause: jest.fn(), dispose: jest.fn(),
  currentTime: jest.fn(), duration: jest.fn(), isDisposed: jest.fn()
};
const mockVideojs = jest.fn(() => mockPlayer);
jest.mock('video.js', () => ({ __esModule: true, default: () => mockVideojs() }));
jest.mock('../services/ipcClient', () => ({
  ipcClient: { getWatchTime: jest.fn(), getVideoHttpUrl: jest.fn(), releaseVideoCache: jest.fn() }
}));

const mockIpc = ipcClient as jest.Mocked<typeof ipcClient>;

beforeEach(() => {
  jest.clearAllMocks();
  mockVideojs.mockReturnValue(mockPlayer);
  mockMetadata = undefined;
  mockPlayer.one.mockImplementation((name, handler) => { if (name === 'loadedmetadata') mockMetadata = handler; });
  mockPlayer.duration.mockReturnValue(1000);
  mockPlayer.play.mockResolvedValue(undefined);
  mockPlayer.isDisposed.mockReturnValue(false);
  mockIpc.getWatchTime.mockResolvedValue({ totalTime: 20, sessionTime: 10, lastPosition: 754 });
  mockIpc.getVideoHttpUrl.mockResolvedValue('http://127.0.0.1/video');
  mockIpc.releaseVideoCache.mockResolvedValue({ success: true });
});

const options = (handleVideoConversion: (path: string) => Promise<PrepareVideoResult>) => ({
  videoPath: '/movie.mkv', containerRef: { current: document.createElement('div') },
  videoRef: { current: null }, onTimeUpdateRef: { current: undefined },
  onPlayerReadyRef: { current: jest.fn() }, handleVideoConversion
});

it('restores the original path position after metadata and before starting playback', async () => {
  const prepare = jest.fn(async () => ({ success: true, path: '/converted.mp4', cacheLeaseId: 'lease-1' }));
  const props = options(prepare);
  const { unmount } = renderHook(() => useVideoJsPlayer(props));
  await waitFor(() => expect(mockPlayer.src).toHaveBeenCalled());
  expect(mockIpc.getWatchTime).toHaveBeenCalledWith('/movie.mkv');
  expect(mockPlayer.play).not.toHaveBeenCalled();
  expect(mockPlayer.currentTime).not.toHaveBeenCalled();
  act(() => { mockMetadata?.(); });
  expect(mockPlayer.currentTime).toHaveBeenCalledWith(754);
  expect(mockPlayer.currentTime.mock.invocationCallOrder[0]).toBeLessThan(mockPlayer.play.mock.invocationCallOrder[0]);
  unmount();
  expect(mockIpc.releaseVideoCache).toHaveBeenCalledWith('lease-1');
  expect(mockPlayer.dispose.mock.invocationCallOrder[0]).toBeLessThan(mockIpc.releaseVideoCache.mock.invocationCallOrder[0]);
});

it('releases a conversion that completes after the player has been closed', async () => {
  let resolve!: (result: PrepareVideoResult) => void;
  const prepare = jest.fn(() => new Promise<PrepareVideoResult>(done => { resolve = done; }));
  const props = options(prepare);
  const { unmount } = renderHook(() => useVideoJsPlayer(props));
  expect(prepare).toHaveBeenCalled();
  unmount();
  await act(async () => { resolve({ success: true, path: '/converted.mp4', cacheLeaseId: 'late-lease' }); });
  expect(mockIpc.releaseVideoCache).toHaveBeenCalledWith('late-lease');
  expect(mockVideojs).not.toHaveBeenCalled();
});

it('uses the actual container MIME returned by preparation instead of the extension', async () => {
  const prepare = jest.fn(async () => ({
    success: true, path: '/actually-webm.mp4', mimeType: 'video/webm', strategy: 'remux' as const
  }));
  const { unmount } = renderHook(() => useVideoJsPlayer(options(prepare)));
  await waitFor(() => expect(mockPlayer.src).toHaveBeenCalled());
  expect(mockPlayer.src).toHaveBeenCalledWith({ src: 'http://127.0.0.1/video', type: 'video/webm' });
  unmount();
});
