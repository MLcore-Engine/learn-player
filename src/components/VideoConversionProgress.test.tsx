import { act, render, screen } from '@testing-library/react';
import VideoConversionProgress from './VideoConversionProgress';
import { ipcClient } from '../services/ipcClient';

jest.mock('../services/ipcClient', () => ({
  ipcClient: { onConversionProgress: jest.fn() }
}));

const mockIpc = ipcClient as jest.Mocked<typeof ipcClient>;
let listener: ((...args: unknown[]) => void) | undefined;

beforeEach(() => {
  jest.clearAllMocks();
  listener = undefined;
  mockIpc.onConversionProgress.mockImplementation(callback => {
    listener = callback;
    return () => {};
  });
});

it('shows stream-copy/audio-only phases instead of claiming a full re-encode', () => {
  render(<VideoConversionProgress isVisible videoPath="/movie.mkv" />);
  act(() => listener?.({ inputPath: '/movie.mkv', phase: 'remux', percent: 0 }));
  expect(screen.getByText('无损 remux · 保留原始画质和声音')).toBeInTheDocument();
  act(() => listener?.({ inputPath: '/movie.mkv', phase: 'audio-only', percent: 50 }));
  expect(screen.getByText('仅转换音频 · 保留原始画面')).toBeInTheDocument();
  expect(screen.getByText('50% 完成')).toBeInTheDocument();
});

it('resets progress on fallback and shows processed time when percent is unavailable', () => {
  render(<VideoConversionProgress isVisible videoPath="/movie.avi" />);
  act(() => listener?.({ inputPath: '/movie.avi', phase: 'transcode', encoder: 'h264_videotoolbox', percent: 80 }));
  expect(screen.getByText('80% 完成')).toBeInTheDocument();
  act(() => listener?.({ inputPath: '/movie.avi', phase: 'fallback', percent: 0, encoder: 'libx264', message: '硬件路径失败，回退到 libx264' }));
  expect(screen.getByText('硬件路径失败，回退到 libx264')).toBeInTheDocument();
  expect(screen.getByText('0% 完成')).toBeInTheDocument();
  act(() => listener?.({ inputPath: '/movie.avi', phase: 'transcode', encoder: 'libx264', timemark: '00:00:03.00' }));
  expect(screen.getByText('正在处理 · 已处理 00:00:03.00')).toBeInTheDocument();
});

it('ignores progress belonging to another video', () => {
  render(<VideoConversionProgress isVisible videoPath="/movie.mkv" />);
  act(() => listener?.({ inputPath: '/other.mp4', phase: 'remux', percent: 90 }));
  expect(screen.getByText('准备中…')).toBeInTheDocument();
  expect(screen.queryByText('90% 完成')).not.toBeInTheDocument();
});
