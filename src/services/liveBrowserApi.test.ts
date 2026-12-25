import { createLiveBrowserApi } from './liveBrowserApi';
import { EMPTY_LIVE_SNAPSHOT } from '../types/live';

it('uses one event stream, preserves the last snapshot on transient failure, and falls back after permanent failure', async () => {
  const location = jest.spyOn(window, 'location', 'get').mockReturnValue({
    protocol: 'http:', hostname: '127.0.0.1', pathname: '/live/' + 'a'.repeat(64) + '/',
  } as Location);
  const oldEventSource = Object.getOwnPropertyDescriptor(window, 'EventSource');
  const oldFetch = Object.getOwnPropertyDescriptor(window, 'fetch');
  const value = { ...EMPTY_LIVE_SNAPSHOT, observedAt: Date.now(), english: 'Actual subtitle' };
  const mockFetch = jest.fn(async () => ({ ok: true, json: async () => value }));
  class TestEventSource {
    static CLOSED = 2;
    static instance: TestEventSource;
    readyState = 1;
    onmessage?: (event: { data: string }) => void;
    onerror?: () => void;
    close = jest.fn();
    constructor(public url: string) { TestEventSource.instance = this; }
  }
  Object.defineProperty(window, 'EventSource', { configurable: true, value: TestEventSource });
  Object.defineProperty(window, 'fetch', { configurable: true, value: mockFetch });
  jest.useFakeTimers();
  try {
    const listener = jest.fn();
    const cleanup = createLiveBrowserApi()!.onSnapshot(listener);
    const events = TestEventSource.instance;
    expect(events.url).toBe('events');
    events.onmessage?.({ data: JSON.stringify(value) });
    expect(listener).toHaveBeenLastCalledWith(value);
    events.onerror?.();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(mockFetch).not.toHaveBeenCalled();
    events.readyState = TestEventSource.CLOSED;
    events.onerror?.();
    expect(events.close).toHaveBeenCalled();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(2);
    cleanup();
    jest.advanceTimersByTime(2000);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
    location.mockRestore();
    if (oldEventSource) Object.defineProperty(window, 'EventSource', oldEventSource);
    else Reflect.deleteProperty(window, 'EventSource');
    if (oldFetch) Object.defineProperty(window, 'fetch', oldFetch);
    else Reflect.deleteProperty(window, 'fetch');
  }
});
