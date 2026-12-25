import { act, renderHook, waitFor } from '@testing-library/react';
import { DEFAULT_LIVE_SETTINGS, DEFAULT_LIVE_STATE, type LiveState } from '../types/live';
import { ipcClient } from '../services/ipcClient';
import useLiveMode from './useLiveMode';

jest.mock('../services/ipcClient', () => ({
  ipcClient: {
    isAvailable: jest.fn(),
    getLiveState: jest.fn(),
    setLiveMode: jest.fn(),
    setLiveSettings: jest.fn(),
    setLiveOutputOpen: jest.fn(),
    setLiveBrowserOutputOpen: jest.fn(),
    onLiveState: jest.fn()
  }
}));

const mockedClient = jest.mocked(ipcClient);
const browserUrl = `http://127.0.0.1:8765/live/${'a'.repeat(64)}/`;

beforeEach(() => {
  jest.clearAllMocks();
  mockedClient.isAvailable.mockReturnValue(true);
  mockedClient.onLiveState.mockReturnValue(() => {});
  mockedClient.getLiveState.mockResolvedValue({
    success: true,
    state: { ...DEFAULT_LIVE_STATE, settings: DEFAULT_LIVE_SETTINGS }
  });
});

it('mirrors main-process live state and controls the OBS browser source', async () => {
  let pushState: ((state: LiveState) => void) | undefined;
  mockedClient.onLiveState.mockImplementation(listener => {
    pushState = listener;
    return () => {};
  });
  mockedClient.setLiveBrowserOutputOpen.mockResolvedValue({
    success: true,
    state: {
      ...DEFAULT_LIVE_STATE,
      browserOutputOpen: true,
      browserOutputUrl: browserUrl
    }
  });

  const { result } = renderHook(() => useLiveMode());
  await waitFor(() => expect(result.current.available).toBe(true));

  await act(async () => { await result.current.setBrowserOutputOpen(true); });
  expect(mockedClient.setLiveBrowserOutputOpen).toHaveBeenCalledWith(true);
  expect(result.current.state).toMatchObject({
    browserOutputOpen: true,
    browserOutputUrl: browserUrl
  });

  act(() => pushState?.({
    ...DEFAULT_LIVE_STATE,
    mode: 'portrait',
    browserOutputOpen: false,
    browserOutputUrl: null
  }));
  expect(result.current.state).toMatchObject({
    mode: 'portrait', browserOutputOpen: false, browserOutputUrl: null
  });
});

it('surfaces browser source failures without discarding the last known state', async () => {
  mockedClient.setLiveBrowserOutputOpen.mockResolvedValue({
    success: false,
    state: DEFAULT_LIVE_STATE,
    error: '端口被占用'
  });
  const { result } = renderHook(() => useLiveMode());
  await waitFor(() => expect(result.current.available).toBe(true));
  await act(async () => { await result.current.setBrowserOutputOpen(true); });
  expect(result.current.error).toBe('端口被占用');
});
