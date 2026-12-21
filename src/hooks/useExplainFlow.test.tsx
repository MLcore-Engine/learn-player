import { renderHook, act, waitFor } from '@testing-library/react';
import { EXPLANATION_PROMPT_VERSION } from '../types/ai';
import type { ExplanationCacheIdentity } from '../types/ai';

const mockStreamExplanation = jest.fn();
const mockCancelAIStream = jest.fn();
const mockFindCachedExplanation = jest.fn();
const mockSaveExplanationCache = jest.fn();
const mockCreateHighlight = jest.fn();
const mockSetExplanation = jest.fn();
const mockSetAiLoading = jest.fn();
const mockSetSelectedText = jest.fn();
const mockGetApiConfig = jest.fn();
let mockVideoPath = '/v/movie.mp4';
let mockPlayerTime = 10;
let mockSubtitles = [
  { start: 4, end: 8, text: 'We walked downtown.' },
  { start: 8, end: 12, text: 'The bank was closed.' },
  { start: 12, end: 16, text: 'So we went home.' }
];

jest.mock('../services/aiService', () => ({
  __esModule: true,
  default: {
    getConfiguredModel: () => 'step-5',
    getApiConfig: (...args: unknown[]) => mockGetApiConfig(...args),
    streamExplanation: (...args: unknown[]) => mockStreamExplanation(...args)
  },
  cancelAIStream: (...args: unknown[]) => mockCancelAIStream(...args)
}));

jest.mock('../services/highlightService', () => ({
  createHighlight: (...args: unknown[]) => mockCreateHighlight(...args),
  findCachedExplanation: (...args: unknown[]) => mockFindCachedExplanation(...args),
  saveExplanationCache: (...args: unknown[]) => mockSaveExplanationCache(...args)
}));

jest.mock('../contexts/AppContext', () => ({
  useAI: () => ({
    setSelectedText: mockSetSelectedText,
    setExplanation: mockSetExplanation,
    setLoading: mockSetAiLoading
  }),
  useVideo: () => ({
    isLoaded: true,
    playerRef: { current: { currentTime: () => mockPlayerTime } },
    videoPath: mockVideoPath
  })
}));

jest.mock('../contexts/SubtitleContext', () => ({
  useSubtitles: () => ({ subtitles: mockSubtitles })
}));

import useExplainFlow from './useExplainFlow';

const setup = () => renderHook(() => useExplainFlow({ hasExternalSubtitles: false }));

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const expectedIdentity = (overrides: Partial<ExplanationCacheIdentity> = {}) => ({
  context: { sentence: 'The bank was closed.', before: 'We walked downtown.', after: 'So we went home.' },
  language: 'zh',
  model: 'step-5',
  promptVersion: EXPLANATION_PROMPT_VERSION,
  origin: 'ai',
  lookupKind: 'word',
  ...overrides
});

beforeEach(() => {
  jest.clearAllMocks();
  mockVideoPath = '/v/movie.mp4';
  mockPlayerTime = 10;
  mockSubtitles = [
    { start: 4, end: 8, text: 'We walked downtown.' },
    { start: 8, end: 12, text: 'The bank was closed.' },
    { start: 12, end: 16, text: 'So we went home.' }
  ];
  mockGetApiConfig.mockResolvedValue({ model: 'step-5' });
  mockSaveExplanationCache.mockResolvedValue({ success: true, cacheKey: 'key' });
  mockStreamExplanation.mockResolvedValue('AI 实时讲解内容');
});

describe('useExplainFlow context-aware explanation cache', () => {
  it('uses actual playback to build current/neighboring cue context and saves one learning query', async () => {
    mockFindCachedExplanation.mockResolvedValue(null);
    const { result } = setup();

    await act(async () => {
      await result.current.handleExplain('zh', 'bank');
    });

    expect(mockFindCachedExplanation).toHaveBeenCalledWith('/v/movie.mp4', 'bank', expectedIdentity());
    expect(mockStreamExplanation).toHaveBeenCalledWith(
      'bank',
      expect.any(Object),
      expect.objectContaining({
        language: 'zh',
        currentTime: 10,
        context: expectedIdentity().context,
        lookupKind: 'word',
        model: 'step-5'
      })
    );
    expect(mockSaveExplanationCache).toHaveBeenCalledTimes(1);
    expect(mockSaveExplanationCache).toHaveBeenCalledWith(expect.objectContaining({
      videoPath: '/v/movie.mp4', text: 'bank', explanation: 'AI 实时讲解内容',
      language: 'zh', startTime: 10
    }));
    expect(mockCreateHighlight).not.toHaveBeenCalled();
  });

  it('prefers startTimeFromSubtitle over later playback position', async () => {
    mockFindCachedExplanation.mockResolvedValue(null);
    mockPlayerTime = 30;
    const { result } = setup();

    await act(async () => {
      await result.current.handleExplain('zh', 'downtown', 5);
    });

    expect(mockFindCachedExplanation).toHaveBeenCalledWith('/v/movie.mp4', 'downtown', expectedIdentity({
      context: { sentence: 'We walked downtown.', before: '', after: 'The bank was closed.' }
    }));
    expect(mockStreamExplanation).toHaveBeenCalledWith(
      'downtown', expect.any(Object), expect.objectContaining({ currentTime: 5 })
    );
  });

  it('keeps no-subtitle/OCR lookup working with an explicit empty context', async () => {
    mockSubtitles = [];
    mockFindCachedExplanation.mockResolvedValue(null);
    const { result } = setup();

    await act(async () => {
      await result.current.handleExplain('zh', 'Hello there.');
    });

    expect(mockFindCachedExplanation).toHaveBeenCalledWith('/v/movie.mp4', 'Hello there.', expectedIdentity({
      context: { sentence: '', before: '', after: '' }, lookupKind: 'sentence'
    }));
    expect(mockStreamExplanation).toHaveBeenCalledTimes(1);
  });

  it('reuses an equivalent English cache entry without AI and records the requested language once', async () => {
    mockFindCachedExplanation.mockResolvedValue('**bank** /bæŋk/ noun: a financial institution.');
    const { result } = setup();

    await act(async () => {
      await result.current.handleExplain('en', 'bank');
    });

    expect(mockFindCachedExplanation).toHaveBeenCalledWith('/v/movie.mp4', 'bank', expectedIdentity({ language: 'en' }));
    expect(mockStreamExplanation).not.toHaveBeenCalled();
    expect(mockSaveExplanationCache).toHaveBeenCalledTimes(1);
    expect(mockSaveExplanationCache).toHaveBeenCalledWith(expect.objectContaining({
      text: 'bank', language: 'en', explanation: '**bank** /bæŋk/ noun: a financial institution.'
    }));
    expect(mockSetExplanation).toHaveBeenLastCalledWith('**bank** /bæŋk/ noun: a financial institution.');
  });

  it('continues to AI when cache lookup fails', async () => {
    mockFindCachedExplanation.mockRejectedValue(new Error('db down'));
    const { result } = setup();

    await act(async () => {
      await result.current.handleExplain('zh', 'bank');
    });

    expect(mockStreamExplanation).toHaveBeenCalledTimes(1);
    expect(mockSaveExplanationCache).toHaveBeenCalledTimes(1);
  });

  it('keeps a successful AI answer visible when the cache write fails', async () => {
    mockFindCachedExplanation.mockResolvedValue(null);
    mockSaveExplanationCache.mockResolvedValue({ error: 'disk full' });
    const { result } = setup();

    await act(async () => {
      await result.current.handleExplain('zh', 'bank');
    });

    expect(mockSetExplanation).toHaveBeenLastCalledWith('AI 实时讲解内容');
    expect(result.current.explainLoading).toBe(false);
  });

  it('falls back to the configured model when credential/config resolution fails', async () => {
    mockGetApiConfig.mockRejectedValue(new Error('config unavailable'));
    mockFindCachedExplanation.mockResolvedValue(null);
    const { result } = setup();

    await act(async () => {
      await result.current.handleExplain('zh', 'bank');
    });

    expect(mockGetApiConfig).toHaveBeenCalledWith({ requireApiKey: false });
    expect(mockFindCachedExplanation).toHaveBeenCalledWith('/v/movie.mp4', 'bank', expectedIdentity());
    expect(mockStreamExplanation).toHaveBeenCalledTimes(1);
  });

  it('does not query or call AI without explainable text', async () => {
    const { result } = setup();
    const spy = jest.spyOn(window, 'alert').mockImplementation(() => {});

    await act(async () => {
      await result.current.handleExplain('zh', '');
    });

    expect(mockFindCachedExplanation).not.toHaveBeenCalled();
    expect(mockStreamExplanation).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('clears partial output after a stream failure', async () => {
    mockFindCachedExplanation.mockResolvedValue(null);
    mockStreamExplanation.mockImplementation(async (_text, handlers) => {
      handlers.onDelta('partial', 'partial');
      throw new Error('stream failed');
    });
    const { result } = setup();

    await act(async () => {
      await result.current.handleExplain('zh', 'bank');
    });

    expect(mockSetExplanation).toHaveBeenLastCalledWith('');
    expect(mockSaveExplanationCache).not.toHaveBeenCalled();
    expect(result.current.explainLoading).toBe(false);
  });

  it('aborts a started stream on cancel and never saves partial output', async () => {
    mockFindCachedExplanation.mockResolvedValue(null);
    const stream = deferred<string>();
    mockStreamExplanation.mockImplementation((_text, handlers) => {
      handlers.onStart('request-1');
      handlers.onDelta('partial', 'partial');
      return stream.promise;
    });
    const { result } = setup();
    let explainPromise!: Promise<void>;

    await act(async () => {
      explainPromise = result.current.handleExplain('zh', 'bank');
      await Promise.resolve();
    });
    await waitFor(() => expect(mockStreamExplanation).toHaveBeenCalled());

    act(() => result.current.cancelExplain());
    expect(mockCancelAIStream).toHaveBeenCalledWith('request-1');
    expect(result.current.explainLoading).toBe(false);

    await act(async () => {
      stream.resolve('partial');
      await explainPromise;
    });
    expect(mockSaveExplanationCache).not.toHaveBeenCalled();
    expect(mockSetExplanation).toHaveBeenLastCalledWith('');
  });

  it('aborts a stream whose id arrives after cancellation', async () => {
    mockFindCachedExplanation.mockResolvedValue(null);
    let handlers!: { onStart: (requestId: string) => void };
    const stream = deferred<string>();
    mockStreamExplanation.mockImplementation((_text, streamHandlers) => {
      handlers = streamHandlers;
      return stream.promise;
    });
    const { result } = setup();
    let explainPromise!: Promise<void>;

    await act(async () => {
      explainPromise = result.current.handleExplain('zh', 'bank');
      await Promise.resolve();
    });
    await waitFor(() => expect(mockStreamExplanation).toHaveBeenCalled());
    act(() => result.current.cancelExplain());
    expect(mockCancelAIStream).not.toHaveBeenCalled();

    await act(async () => {
      handlers.onStart('late-request');
      stream.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      await explainPromise;
    });
    expect(mockCancelAIStream).toHaveBeenCalledWith('late-request');
    expect(mockSaveExplanationCache).not.toHaveBeenCalled();
  });

  it('still ignores an exact duplicate request while one is in flight', async () => {
    mockFindCachedExplanation.mockResolvedValue(null);
    const stream = deferred<string>();
    mockStreamExplanation.mockReturnValue(stream.promise);
    const { result } = setup();
    let firstPromise!: Promise<void>;
    let duplicatePromise!: Promise<void>;

    await act(async () => {
      firstPromise = result.current.handleExplain('zh', 'bank', 10);
      await Promise.resolve();
    });
    await waitFor(() => expect(mockStreamExplanation).toHaveBeenCalledTimes(1));
    await act(async () => {
      duplicatePromise = result.current.handleExplain('zh', 'bank', 10);
      await duplicatePromise;
    });
    expect(mockStreamExplanation).toHaveBeenCalledTimes(1);

    await act(async () => {
      stream.resolve('answer');
      await firstPromise;
    });
    expect(mockSaveExplanationCache).toHaveBeenCalledTimes(1);
  });

  it('supersedes an in-flight language request and ignores the old answer', async () => {
    mockFindCachedExplanation.mockResolvedValue(null);
    const first = deferred<string>();
    const second = deferred<string>();
    mockStreamExplanation
      .mockImplementationOnce((_text, handlers) => {
        handlers.onStart('zh-request');
        return first.promise;
      })
      .mockImplementationOnce((_text, handlers) => {
        handlers.onStart('en-request');
        return second.promise;
      });
    const { result } = setup();
    let firstPromise!: Promise<void>;
    let secondPromise!: Promise<void>;

    await act(async () => {
      firstPromise = result.current.handleExplain('zh', 'bank');
      await Promise.resolve();
    });
    await waitFor(() => expect(mockStreamExplanation).toHaveBeenCalledTimes(1));

    await act(async () => {
      secondPromise = result.current.handleExplain('en', 'bank');
      await Promise.resolve();
    });
    await waitFor(() => expect(mockStreamExplanation).toHaveBeenCalledTimes(2));
    expect(mockCancelAIStream).toHaveBeenCalledWith('zh-request');

    await act(async () => {
      second.resolve('English answer');
      await secondPromise;
    });
    await act(async () => {
      first.resolve('stale Chinese answer');
      await firstPromise;
    });

    expect(mockSaveExplanationCache).toHaveBeenCalledTimes(1);
    expect(mockSaveExplanationCache).toHaveBeenCalledWith(expect.objectContaining({
      language: 'en', explanation: 'English answer'
    }));
    expect(mockSetExplanation).not.toHaveBeenCalledWith('stale Chinese answer');
    expect(mockSetExplanation).toHaveBeenLastCalledWith('English answer');
  });

  it('invalidates an old video stream and ignores its late result', async () => {
    mockFindCachedExplanation.mockResolvedValue(null);
    const stream = deferred<string>();
    mockStreamExplanation.mockImplementation((_text, handlers) => {
      handlers.onStart('old-video-request');
      return stream.promise;
    });
    const { result, rerender } = setup();
    let explainPromise!: Promise<void>;

    await act(async () => {
      explainPromise = result.current.handleExplain('zh', 'bank');
      await Promise.resolve();
    });
    await waitFor(() => expect(mockStreamExplanation).toHaveBeenCalled());

    mockVideoPath = '/v/new.mp4';
    rerender();
    expect(mockCancelAIStream).toHaveBeenCalledWith('old-video-request');

    await act(async () => {
      stream.resolve('old video answer');
      await explainPromise;
    });
    expect(mockSaveExplanationCache).not.toHaveBeenCalled();
    expect(mockSetExplanation).not.toHaveBeenCalledWith('old video answer');
    expect(result.current.explainLoading).toBe(false);
  });

  it('ignores a cache response that arrives after the video changes', async () => {
    const cache = deferred<string | null>();
    mockFindCachedExplanation.mockReturnValue(cache.promise);
    const { result, rerender } = setup();
    let explainPromise!: Promise<void>;

    await act(async () => {
      explainPromise = result.current.handleExplain('zh', 'bank');
      await Promise.resolve();
    });
    await waitFor(() => expect(mockFindCachedExplanation).toHaveBeenCalled());

    mockVideoPath = '/v/new.mp4';
    rerender();
    await act(async () => {
      cache.resolve('stale cached answer');
      await explainPromise;
    });

    expect(mockStreamExplanation).not.toHaveBeenCalled();
    expect(mockSaveExplanationCache).not.toHaveBeenCalled();
    expect(mockSetExplanation).not.toHaveBeenCalledWith('stale cached answer');
  });
});
