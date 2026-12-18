/**
 * TranscribeButton 测试：渲染、禁用、进度显示、取消与重试回调。
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';

const mockStartTranscribe = jest.fn();
const mockCancelTranscribe = jest.fn();

let mockVideoPath: string | null = '/videos/movie.mp4';
let mockHookState: {
  transcribing: boolean;
  phase: string;
  percent: number;
  message: string;
  error: string | null;
  lastResult: { cueCount: number; cached: boolean } | null;
  startTranscribe: () => Promise<void>;
  cancelTranscribe: () => Promise<void>;
};

jest.mock('../contexts/AppContext', () => ({
  useVideo: () => ({ videoPath: mockVideoPath })
}));

jest.mock('../hooks/useTranscribe', () => ({
  __esModule: true,
  useTranscribe: () => mockHookState,
  default: () => mockHookState
}));

import TranscribeButton from './TranscribeButton';

beforeEach(() => {
  jest.clearAllMocks();
  mockVideoPath = '/videos/movie.mp4';
  mockStartTranscribe.mockResolvedValue(undefined);
  mockCancelTranscribe.mockResolvedValue(undefined);
  mockHookState = {
    transcribing: false,
    phase: 'idle',
    percent: 0,
    message: '',
    error: null,
    lastResult: null,
    startTranscribe: mockStartTranscribe,
    cancelTranscribe: mockCancelTranscribe
  };
});

describe('TranscribeButton', () => {
  it('空闲状态渲染「AI 转写字幕」并可点击开始', () => {
    render(<TranscribeButton />);

    const button = screen.getByRole('button', { name: 'AI 转写字幕' });
    expect(button).toBeEnabled();

    fireEvent.click(button);
    expect(mockStartTranscribe).toHaveBeenCalledTimes(1);
  });

  it('无视频时禁用按钮且点击不触发转写', () => {
    mockVideoPath = null;
    render(<TranscribeButton />);

    const button = screen.getByRole('button', { name: 'AI 转写字幕' });
    expect(button).toBeDisabled();
    expect(screen.getByText('请先打开视频')).toBeInTheDocument();

    fireEvent.click(button);
    expect(mockStartTranscribe).not.toHaveBeenCalled();
  });

  it('转写中显示百分比 + 阶段文案，并提供取消按钮', () => {
    mockHookState = {
      ...mockHookState,
      transcribing: true,
      phase: 'transcribe',
      percent: 42,
      message: '识别中'
    };
    render(<TranscribeButton />);

    const statusButton = screen.getByRole('button', { name: '42% 识别语音' });
    expect(statusButton).toBeDisabled();

    const cancelButton = screen.getByRole('button', { name: '取消' });
    expect(cancelButton).toBeEnabled();
    fireEvent.click(cancelButton);
    expect(mockCancelTranscribe).toHaveBeenCalledTimes(1);
  });

  it('失败时显示错误与重试按钮，点击重试会重新开始', () => {
    mockHookState = {
      ...mockHookState,
      phase: 'error',
      error: '转写失败: 超时'
    };
    render(<TranscribeButton />);

    expect(screen.getByRole('alert')).toHaveTextContent('转写失败: 超时');

    const retryButton = screen.getByRole('button', { name: '重试' });
    expect(retryButton).toBeEnabled();
    fireEvent.click(retryButton);
    expect(mockStartTranscribe).toHaveBeenCalledTimes(1);
  });

  it('命中缓存时提示「已使用缓存」', () => {
    mockHookState = {
      ...mockHookState,
      phase: 'done',
      percent: 100,
      lastResult: { cueCount: 12, cached: true }
    };
    render(<TranscribeButton />);

    expect(screen.getByText('已使用缓存')).toBeInTheDocument();
  });

  it('转写完成未命中缓存时显示生成条数', () => {
    mockHookState = {
      ...mockHookState,
      phase: 'done',
      percent: 100,
      lastResult: { cueCount: 12, cached: false }
    };
    render(<TranscribeButton />);

    expect(screen.getByText('已生成 12 条字幕')).toBeInTheDocument();
  });
});
