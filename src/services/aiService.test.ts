import { waitFor } from '@testing-library/react';
import { AIService, cancelAIStream } from './aiService';
import { ipcClient } from './ipcClient';

jest.mock('axios', () => ({
  __esModule: true,
  default: { create: () => ({ post: jest.fn() }) },
  AxiosError: class AxiosError extends Error {}
}));

jest.mock('./ipcClient', () => ({
  ipcClient: {
    isAvailable: jest.fn(() => true),
    getApiKey: jest.fn(async () => ({ success: true, hasApiKey: true, modelUrl: 'https://example.test/v1' })),
    onAiStream: jest.fn(),
    performAIStream: jest.fn(),
    abortAIStream: jest.fn(async () => undefined)
  }
}));

type StreamListener = (...args: unknown[]) => void;

const abortMock = (): jest.Mock => ipcClient.abortAIStream as jest.Mock;

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe('AIService streaming', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (ipcClient.isAvailable as jest.Mock).mockReturnValue(true);
    (ipcClient.getApiKey as jest.Mock).mockResolvedValue({
      success: true,
      hasApiKey: true,
      modelUrl: 'https://example.test/v1'
    });
    abortMock().mockResolvedValue({ success: true });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('subscribes before invoke, buffers early deltas, and uses an available default model', async () => {
    let listener: StreamListener | undefined;
    const request = deferred<{ success: boolean; requestId: string }>();
    (ipcClient.onAiStream as jest.Mock).mockImplementation((fn: StreamListener) => {
      listener = fn;
      return jest.fn();
    });
    (ipcClient.performAIStream as jest.Mock).mockReturnValue(request.promise);

    const service = new AIService({ apiKey: 'test' });
    const onDelta = jest.fn();
    const promise = service.streamExplanation('hello', { onDelta });
    await waitFor(() => expect(ipcClient.onAiStream).toHaveBeenCalledTimes(1));

    listener?.({ requestId: 'r1', type: 'delta', content: 'early' });
    request.resolve({ success: true, requestId: 'r1' });
    await flushMicrotasks();
    listener?.({ requestId: 'r1', type: 'delta', content: ' delta' });
    listener?.({ requestId: 'r1', type: 'complete' });

    await expect(promise).resolves.toBe('early delta');
    expect(onDelta).toHaveBeenLastCalledWith(' delta', 'early delta');
    const requestData = (ipcClient.performAIStream as jest.Mock).mock.calls[0][0];
    expect(requestData.model).toBe('step-5');
    expect(requestData.max_tokens).toBeGreaterThanOrEqual(4096);
  });

  it('keeps early events isolated by requestId for concurrent streams', async () => {
    const listeners: StreamListener[] = [];
    const emit = (payload: Record<string, unknown>): void => {
      for (const listener of listeners) listener(payload);
    };
    const first = deferred<{ success: boolean; requestId: string }>();
    const second = deferred<{ success: boolean; requestId: string }>();
    (ipcClient.onAiStream as jest.Mock).mockImplementation((fn: StreamListener) => {
      listeners.push(fn);
      return jest.fn();
    });
    (ipcClient.performAIStream as jest.Mock)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const service = new AIService({ apiKey: 'test' });
    const firstPromise = service.streamExplanation('first');
    const secondPromise = service.streamExplanation('second');
    await waitFor(() => expect(ipcClient.performAIStream).toHaveBeenCalledTimes(2));

    emit({ requestId: 'r2', type: 'delta', content: 'B' });
    emit({ requestId: 'r1', type: 'delta', content: 'A' });
    second.resolve({ success: true, requestId: 'r2' });
    first.resolve({ success: true, requestId: 'r1' });
    await flushMicrotasks();
    emit({ requestId: 'r1', type: 'complete' });
    emit({ requestId: 'r2', type: 'complete' });

    await expect(firstPromise).resolves.toBe('A');
    await expect(secondPromise).resolves.toBe('B');
  });

  it('replays an early error through handlers.onError', async () => {
    let listener: StreamListener | undefined;
    const request = deferred<{ success: boolean; requestId: string }>();
    (ipcClient.onAiStream as jest.Mock).mockImplementation((fn: StreamListener) => {
      listener = fn;
      return jest.fn();
    });
    (ipcClient.performAIStream as jest.Mock).mockReturnValue(request.promise);

    const onError = jest.fn();
    const promise = new AIService({ apiKey: 'test' }).streamExplanation('hello', { onError });
    const rejection = expect(promise).rejects.toThrow('early failure');
    await waitFor(() => expect(ipcClient.onAiStream).toHaveBeenCalled());
    listener?.({ requestId: 'r1', type: 'error', message: 'early failure' });
    request.resolve({ success: true, requestId: 'r1' });

    await rejection;
    expect(onError).toHaveBeenCalledWith('early failure');
  });

  it('resets idle timeout for heartbeat and unknown matching event types', async () => {
    jest.useFakeTimers();
    let listener: StreamListener | undefined;
    const request = deferred<{ success: boolean; requestId: string }>();
    (ipcClient.onAiStream as jest.Mock).mockImplementation((fn: StreamListener) => {
      listener = fn;
      return jest.fn();
    });
    (ipcClient.performAIStream as jest.Mock).mockReturnValue(request.promise);

    const onDelta = jest.fn();
    const promise = new AIService({ apiKey: 'test' }).streamExplanation('hello', { onDelta });
    let settled = false;
    void promise.then(() => { settled = true; }, () => { settled = true; });
    await flushMicrotasks();
    expect(ipcClient.onAiStream).toHaveBeenCalled();
    request.resolve({ success: true, requestId: 'r1' });
    await flushMicrotasks();

    jest.advanceTimersByTime(119000);
    listener?.({ requestId: 'r1', type: 'heartbeat' });
    jest.advanceTimersByTime(119000);
    listener?.({ requestId: 'r1', type: 'future-event', value: 1 });
    jest.advanceTimersByTime(119000);
    await flushMicrotasks();
    expect(settled).toBe(false);
    expect(onDelta).not.toHaveBeenCalled();

    listener?.({ requestId: 'r1', type: 'complete' });
    await expect(promise).resolves.toBe('');
  });

  it('never drops a terminal event when the early buffer is full', async () => {
    let listener: StreamListener | undefined;
    const request = deferred<{ success: boolean; requestId: string }>();
    (ipcClient.onAiStream as jest.Mock).mockImplementation((fn: StreamListener) => {
      listener = fn;
      return jest.fn();
    });
    (ipcClient.performAIStream as jest.Mock).mockReturnValue(request.promise);

    const onError = jest.fn();
    const promise = new AIService({ apiKey: 'test' }).streamExplanation('hello', { onError });
    const rejection = expect(promise).rejects.toThrow('buffer full failure');
    await waitFor(() => expect(ipcClient.onAiStream).toHaveBeenCalled());
    for (let i = 0; i < 300; i++) {
      listener?.({ requestId: 'r1', type: 'delta', content: 'x' });
    }
    listener?.({ requestId: 'r1', type: 'error', message: 'buffer full failure' });
    request.resolve({ success: true, requestId: 'r1' });

    await rejection;
    expect(onError).toHaveBeenCalledWith('buffer full failure');
  });

  it('aborts the upstream request and ignores late complete/context writes after cancellation', async () => {
    let listener: StreamListener | undefined;
    const request = deferred<{ success: boolean; requestId: string }>();
    (ipcClient.onAiStream as jest.Mock).mockImplementation((fn: StreamListener) => {
      listener = fn;
      return jest.fn();
    });
    (ipcClient.performAIStream as jest.Mock).mockReturnValue(request.promise);

    const service = new AIService({ apiKey: 'test' });
    service.addContextMessage('user', 'existing context');
    const onStart = jest.fn();
    const onDone = jest.fn();
    const promise = service.streamExplanation('hello', { onStart, onDone });
    const rejection = expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    await waitFor(() => expect(ipcClient.onAiStream).toHaveBeenCalled());
    request.resolve({ success: true, requestId: 'r1' });
    await waitFor(() => expect(onStart).toHaveBeenCalledWith('r1'));

    await cancelAIStream('r1');
    expect(abortMock()).toHaveBeenCalledWith('r1');
    listener?.({ requestId: 'r1', type: 'complete' });

    await rejection;
    expect(onDone).not.toHaveBeenCalled();
    const internal = service as unknown as { context: Array<{ role: string; content: string }> };
    expect(internal.context).toEqual([{ role: 'user', content: 'existing context' }]);
  });

  it('allows options.model to override the default', async () => {
    let listener: StreamListener | undefined;
    (ipcClient.onAiStream as jest.Mock).mockImplementation((fn: StreamListener) => {
      listener = fn;
      return jest.fn();
    });
    (ipcClient.performAIStream as jest.Mock).mockResolvedValue({ success: true, requestId: 'r1' });

    const promise = new AIService({ apiKey: 'test' }).streamExplanation('hello', {}, { model: 'step-5' });
    await waitFor(() => expect(ipcClient.performAIStream).toHaveBeenCalled());
    listener?.({ requestId: 'r1', type: 'complete' });
    await promise;

    expect((ipcClient.performAIStream as jest.Mock).mock.calls[0][0].model).toBe('step-5');
  });
});
