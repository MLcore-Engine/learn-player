/**
 * useTranscribe 测试：覆盖成功 / 缓存命中 / 失败 / 取消 / 进度过滤 / 卸载清理。
 * 全部离线运行，mock ipcClient 与 AppContext。
 */
import { renderHook, act } from '@testing-library/react';

const mockIsAvailable = jest.fn();
const mockTranscribeVideo = jest.fn();
const mockAbortTranscribe = jest.fn();
const mockOnAsrProgress = jest.fn();

jest.mock('../services/ipcClient', () => ({
  __esModule: true,
  default: {
    isAvailable: (...args: unknown[]) => mockIsAvailable(...args),
    transcribeVideo: (...args: unknown[]) => mockTranscribeVideo(...args),
    abortTranscribe: (...args: unknown[]) => mockAbortTranscribe(...args),
    onAsrProgress: (...args: unknown[]) => mockOnAsrProgress(...args)
  },
  ipcClient: {
    isAvailable: (...args: unknown[]) => mockIsAvailable(...args),
    transcribeVideo: (...args: unknown[]) => mockTranscribeVideo(...args),
    abortTranscribe: (...args: unknown[]) => mockAbortTranscribe(...args),
    onAsrProgress: (...args: unknown[]) => mockOnAsrProgress(...args)
  }
}));

let mockVideoPath: string | null = '/videos/movie.mp4';

jest.mock('../contexts/AppContext', () => ({
  useVideo: () => ({ videoPath: mockVideoPath })
}));

import { useTranscribe, type AsrProgressPayload } from './useTranscribe';

type ProgressListener = (payload: AsrProgressPayload) => void;

let progressListener: ProgressListener | null = null;
let unsubscribeMock: jest.Mock;

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const setup = () => renderHook(() => useTranscribe());

beforeEach(() => {
  jest.clearAllMocks();
  mockVideoPath = '/videos/movie.mp4';
  mockIsAvailable.mockReturnValue(true);
  unsubscribeMock = jest.fn();
  progressListener = null;
  mockOnAsrProgress.mockImplementation((listener: ProgressListener) => {
    progressListener = listener;
    return unsubscribeMock;
  });
  mockAbortTranscribe.mockResolvedValue({ success: true });
});

describe('useTranscribe', () => {
  it('成功转写：保存 lastResult（cue 数量、缓存状态）并调用 unsubscribe', async () => {
    mockTranscribeVideo.mockResolvedValue({
      success: true,
      cues: [
        { start: 0, end: 1, text: 'hello' },
        { start: 1, end: 2, text: 'world' }
      ],
      cached: false,
      model: 'step-asr',
      chunks: 2
    });

    const { result } = setup();
    expect(result.current.transcribing).toBe(false);
    expect(result.current.phase).toBe('idle');

    await act(async () => {
      await result.current.startTranscribe();
    });

    expect(mockTranscribeVideo).toHaveBeenCalledTimes(1);
    const arg = mockTranscribeVideo.mock.calls[0][0];
    expect(arg.videoPath).toBe('/videos/movie.mp4');
    expect(arg.requestId).toMatch(/^asr_\d+_/);

    expect(result.current.transcribing).toBe(false);
    expect(result.current.phase).toBe('done');
    expect(result.current.percent).toBe(100);
    expect(result.current.error).toBeNull();
    expect(result.current.lastResult).toEqual({
      cueCount: 2,
      cached: false,
      text: undefined,
      model: 'step-asr',
      chunks: 2
    });
    expect(unsubscribeMock).toHaveBeenCalledTimes(1);
  });

  it('缓存命中：lastResult.cached 为 true', async () => {
    mockTranscribeVideo.mockResolvedValue({
      success: true,
      cues: [{ start: 0, end: 1, text: 'cached' }],
      cached: true
    });

    const { result } = setup();
    await act(async () => {
      await result.current.startTranscribe();
    });

    expect(result.current.lastResult).toEqual(
      expect.objectContaining({ cueCount: 1, cached: true })
    );
    expect(result.current.message).toBe('已使用缓存');
    expect(result.current.error).toBeNull();
  });

  it('失败：设置 error 与 error 阶段', async () => {
    mockTranscribeVideo.mockResolvedValue({ success: false, error: '网络错误' });

    const { result } = setup();
    await act(async () => {
      await result.current.startTranscribe();
    });

    expect(result.current.transcribing).toBe(false);
    expect(result.current.phase).toBe('error');
    expect(result.current.error).toBe('网络错误');
    expect(result.current.lastResult).toBeNull();
  });

  it('取消：调用 abortTranscribe，并在结果 canceled 时设置 canceled 状态', async () => {
    const pending = deferred<{ success: boolean; canceled: boolean }>();
    mockTranscribeVideo.mockReturnValue(pending.promise);

    const { result } = setup();
    let startPromise: Promise<void>;
    act(() => {
      startPromise = result.current.startTranscribe();
    });

    expect(result.current.transcribing).toBe(true);
    const requestId = mockTranscribeVideo.mock.calls[0][0].requestId;

    await act(async () => {
      await result.current.cancelTranscribe();
    });

    expect(mockAbortTranscribe).toHaveBeenCalledWith(requestId);

    await act(async () => {
      pending.resolve({ success: false, canceled: true });
      await startPromise!;
    });

    expect(result.current.transcribing).toBe(false);
    expect(result.current.phase).toBe('canceled');
    expect(result.current.error).toBeNull();
  });

  it('进度过滤：只处理匹配自己 requestId 的进度', async () => {
    const pending = deferred<{ success: boolean; cues: []; cached: boolean }>();
    mockTranscribeVideo.mockReturnValue(pending.promise);

    const { result } = setup();
    let startPromise: Promise<void>;
    act(() => {
      startPromise = result.current.startTranscribe();
    });

    const requestId = mockTranscribeVideo.mock.calls[0][0].requestId;

    act(() => {
      progressListener?.({
        requestId: 'asr_other_xxx',
        phase: 'transcribe',
        percent: 99,
        message: '别人的进度'
      });
    });
    expect(result.current.percent).toBe(0);
    expect(result.current.phase).toBe('probe');
    expect(result.current.message).toBe('');

    act(() => {
      progressListener?.({
        requestId,
        phase: 'transcribe',
        chunkIndex: 2,
        totalChunks: 5,
        percent: 42.4,
        message: '识别第 2 段'
      });
    });
    expect(result.current.percent).toBe(42);
    expect(result.current.phase).toBe('transcribe');
    expect(result.current.message).toBe('识别第 2 段');

    await act(async () => {
      pending.resolve({ success: true, cues: [], cached: false });
      await startPromise!;
    });

    expect(result.current.percent).toBe(100);
    expect(result.current.phase).toBe('done');
  });

  it('防重复点击：转写中再次调用会被忽略', async () => {
    const pending = deferred<{ success: boolean; cues: []; cached: boolean }>();
    mockTranscribeVideo.mockReturnValue(pending.promise);

    const { result } = setup();
    let startPromise: Promise<void>;
    act(() => {
      startPromise = result.current.startTranscribe();
    });
    await act(async () => {
      await result.current.startTranscribe();
    });

    expect(mockTranscribeVideo).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ success: true, cues: [], cached: false });
      await startPromise!;
    });
  });

  it('卸载清理：取消进度订阅并中止进行中的转写', async () => {
    const pending = deferred<{ success: boolean; cues: []; cached: boolean }>();
    mockTranscribeVideo.mockReturnValue(pending.promise);

    const { result, unmount } = setup();
    act(() => {
      void result.current.startTranscribe();
    });

    const requestId = mockTranscribeVideo.mock.calls[0][0].requestId;

    unmount();

    expect(unsubscribeMock).toHaveBeenCalledTimes(1);
    expect(mockAbortTranscribe).toHaveBeenCalledWith(requestId);

    // 卸载后 promise 解析不应抛错
    await act(async () => {
      pending.resolve({ success: true, cues: [], cached: false });
      await Promise.resolve();
    });
  });

  it('Electron API 不可用：给出明确错误且不发起转写', async () => {
    mockIsAvailable.mockReturnValue(false);

    const { result } = setup();
    await act(async () => {
      await result.current.startTranscribe();
    });

    expect(mockTranscribeVideo).not.toHaveBeenCalled();
    expect(result.current.phase).toBe('error');
    expect(result.current.error).toBe('Electron API不可用，无法转写字幕');
    expect(result.current.transcribing).toBe(false);
  });
});
