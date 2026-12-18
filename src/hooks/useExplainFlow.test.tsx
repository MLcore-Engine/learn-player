/**
 * useExplainFlow 测试：验证 AI 讲解缓存的命中/未命中行为。
 *
 * 运行：CI=true npm test -- --testPathPattern=useExplainFlow
 */
import React from 'react';
import { renderHook, act, waitFor } from '@testing-library/react';

const mockStreamExplanation = jest.fn();
const mockCancelAIStream = jest.fn();
const mockFindCachedExplanation = jest.fn();
const mockCreateHighlight = jest.fn();
const mockSetExplanation = jest.fn();

jest.mock('../services/aiService', () => ({
  __esModule: true,
  default: { streamExplanation: (...args: unknown[]) => mockStreamExplanation(...args) },
  cancelAIStream: (...args: unknown[]) => mockCancelAIStream(...args)
}));

jest.mock('../services/highlightService', () => ({
  createHighlight: (...args: unknown[]) => mockCreateHighlight(...args),
  findCachedExplanation: (...args: unknown[]) => mockFindCachedExplanation(...args)
}));

// hook 通过 AppContext 取 AI / Video 状态，这里替换成最小可用实现
jest.mock('../contexts/AppContext', () => ({
  useAI: () => ({
    setSelectedText: jest.fn(),
    setExplanation: mockSetExplanation,
    setLoading: jest.fn()
  }),
  useVideo: () => ({
    isLoaded: true,
    playerRef: { current: null },
    videoPath: '/v/movie.mp4'
  })
}));

import useExplainFlow from './useExplainFlow';

const setup = () => renderHook(() => useExplainFlow({ hasExternalSubtitles: false }));

beforeEach(() => {
  jest.clearAllMocks();
  mockCreateHighlight.mockResolvedValue({ success: true });
  mockStreamExplanation.mockResolvedValue('AI 实时讲解内容');
});

describe('useExplainFlow 讲解缓存', () => {
  it('未命中缓存时走 AI 流式讲解', async () => {
    mockFindCachedExplanation.mockResolvedValue(null);
    const { result } = setup();

    await act(async () => {
      await result.current.handleExplain('zh', 'glimpse');
    });

    expect(mockFindCachedExplanation).toHaveBeenCalledWith('/v/movie.mp4', 'glimpse');
    expect(mockStreamExplanation).toHaveBeenCalledTimes(1);
    expect(mockCreateHighlight).toHaveBeenCalledWith(
      expect.objectContaining({ original_text: 'glimpse', explanation: 'AI 实时讲解内容' })
    );
  });

  it('命中缓存时不调用 AI，直接复用旧讲解', async () => {
    mockFindCachedExplanation.mockResolvedValue('**glimpse** /ɡlɪmps/ 旧讲解');
    const { result } = setup();

    await act(async () => {
      await result.current.handleExplain('zh', 'glimpse');
    });

    expect(mockStreamExplanation).not.toHaveBeenCalled();
    // 仍会 UPSERT 一次，保证 query_count + 1
    expect(mockCreateHighlight).toHaveBeenCalledWith(
      expect.objectContaining({ original_text: 'glimpse', explanation: '**glimpse** /ɡlɪmps/ 旧讲解' })
    );
  });

  it('缓存查询抛异常时不阻塞主流程，仍然走 AI', async () => {
    mockFindCachedExplanation.mockRejectedValue(new Error('db down'));
    const { result } = setup();

    await act(async () => {
      await result.current.handleExplain('zh', 'glimpse');
    });

    expect(mockStreamExplanation).toHaveBeenCalledTimes(1);
  });

  it('没有可解释文字时不查缓存、不调 AI', async () => {
    const { result } = setup();
    const spy = jest.spyOn(window, 'alert').mockImplementation(() => {});

    await act(async () => {
      await result.current.handleExplain('zh', '');
    });

    expect(mockFindCachedExplanation).not.toHaveBeenCalled();
    expect(mockStreamExplanation).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('流式失败后清除部分输出，不保留定时器中的旧文本', async () => {
    mockFindCachedExplanation.mockResolvedValue(null);
    mockStreamExplanation.mockImplementation(async (_text, handlers) => {
      handlers.onDelta('partial', 'partial');
      throw new Error('stream failed');
    });
    const { result } = setup();

    await act(async () => {
      await result.current.handleExplain('zh', 'glimpse');
    });

    expect(mockSetExplanation).toHaveBeenLastCalledWith('');
    expect(result.current.explainLoading).toBe(false);
  });

  it('取消时 abort 已开始的底层流，并且不保存部分讲解', async () => {
    mockFindCachedExplanation.mockResolvedValue(null);
    let resolveStream!: (value: string) => void;
    mockStreamExplanation.mockImplementation((_text, handlers) => {
      handlers.onStart('request-1');
      handlers.onDelta('partial', 'partial');
      return new Promise<string>((resolve) => { resolveStream = resolve; });
    });
    const { result } = setup();
    let explainPromise!: Promise<void>;

    await act(async () => {
      explainPromise = result.current.handleExplain('zh', 'glimpse');
      await Promise.resolve();
    });
    await waitFor(() => expect(mockStreamExplanation).toHaveBeenCalled());

    act(() => result.current.cancelExplain());
    expect(mockCancelAIStream).toHaveBeenCalledWith('request-1');
    expect(result.current.explainLoading).toBe(false);

    await act(async () => {
      resolveStream('partial');
      await explainPromise;
    });
    expect(mockCreateHighlight).not.toHaveBeenCalled();
    expect(mockSetExplanation).toHaveBeenLastCalledWith('');
  });

  it('取消发生在 onStart 前时，在拿到 requestId 后立即 abort', async () => {
    mockFindCachedExplanation.mockResolvedValue(null);
    let handlers!: { onStart: (requestId: string) => void };
    let rejectStream!: (reason: Error) => void;
    mockStreamExplanation.mockImplementation((_text, streamHandlers) => {
      handlers = streamHandlers;
      return new Promise<string>((_resolve, reject) => { rejectStream = reject; });
    });
    const { result } = setup();
    let explainPromise!: Promise<void>;

    await act(async () => {
      explainPromise = result.current.handleExplain('zh', 'glimpse');
      await Promise.resolve();
    });
    await waitFor(() => expect(mockStreamExplanation).toHaveBeenCalled());
    act(() => result.current.cancelExplain());
    expect(mockCancelAIStream).not.toHaveBeenCalled();

    await act(async () => {
      handlers.onStart('late-request');
      const aborted = new Error('aborted');
      aborted.name = 'AbortError';
      rejectStream(aborted);
      await explainPromise;
    });
    expect(mockCancelAIStream).toHaveBeenCalledWith('late-request');
    expect(mockCreateHighlight).not.toHaveBeenCalled();
  });

  it('连续 explain 时 loading 状态正确回归', async () => {
    mockFindCachedExplanation.mockResolvedValue(null);
    const { result } = setup();

    await act(async () => {
      await result.current.handleExplain('zh', 'glimpse');
    });

    await waitFor(() => expect(result.current.explainLoading).toBe(false));
  });
});
