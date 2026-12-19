import { act, renderHook, waitFor } from '@testing-library/react';
import { useSubtitle } from './useSubtitle';
import { ipcClient } from '../services/ipcClient';

let mockPath: string | null = '/video.mp4';
let mockOnLoaded: (payload: unknown) => void;
jest.mock('../contexts/AppContext', () => ({ useVideo: () => ({ videoPath: mockPath }) }));
jest.mock('../services/ipcClient', () => ({ ipcClient: {
  isAvailable: jest.fn(), onSubtitleLoaded: jest.fn(), findMatchingSubtitle: jest.fn(),
  loadSubtitle: jest.fn(), selectSubtitle: jest.fn()
} }));
const mockIpc = ipcClient as jest.Mocked<typeof ipcClient>;

beforeEach(() => {
  mockPath = '/video.mp4';
  mockIpc.isAvailable.mockReturnValue(true);
  mockIpc.onSubtitleLoaded.mockImplementation(listener => { mockOnLoaded = listener; return jest.fn(); });
  mockIpc.findMatchingSubtitle.mockResolvedValue(null);
});

it('automatically loads the subtitle with the same basename', async () => {
  mockIpc.findMatchingSubtitle.mockResolvedValue('/video.srt');
  const { result } = renderHook(useSubtitle);
  await waitFor(() => expect(mockIpc.loadSubtitle).toHaveBeenCalledWith('/video.srt', '/video.mp4'));
  act(() => mockOnLoaded({ success: true, videoPath: '/video.mp4', subtitles: [{ start: 1, end: 2, text: 'Hello.' }] }));
  expect(result.current.subtitles[0].text).toBe('Hello.');
});

it('a delayed automatic lookup cannot replace a manually selected subtitle', async () => {
  let finish!: (path: string | null) => void;
  mockIpc.findMatchingSubtitle.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const { result } = renderHook(useSubtitle);
  act(() => result.current.loadSubtitle('/manual.srt'));
  await act(async () => { finish('/video.srt'); });
  expect(mockIpc.loadSubtitle).toHaveBeenCalledTimes(1);
  expect(mockIpc.loadSubtitle).toHaveBeenCalledWith('/manual.srt', '/video.mp4');
});
