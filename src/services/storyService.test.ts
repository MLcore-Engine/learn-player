import { waitFor } from '@testing-library/react';

jest.mock('./ipcClient', () => ({
  ipcClient: {
    isAvailable: jest.fn(() => true),
    onAiStream: jest.fn(),
    performAIStream: jest.fn()
  }
}));

jest.mock('./aiConfigService', () => ({
  resolveAiConfig: jest.fn(async () => ({
    apiKey: 'test',
    apiUrl: 'https://example.test/v1',
    model: 'step-3.5-flash',
    source: { apiKey: 'local', modelUrl: 'local' }
  }))
}));

import { ipcClient } from './ipcClient';
import { resolveAiConfig } from './aiConfigService';
import { generateStoryText, formatStoryCreatedDate } from './storyService';
import { formatLocalDate } from '../utils/localDate';
import type { GenerateStoryTextOptions } from './storyService';

type StreamListener = (...args: unknown[]) => void;

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
};

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

const options = (overrides: Partial<GenerateStoryTextOptions> = {}): GenerateStoryTextOptions => ({
  words: ['glimpse', 'detailed'],
  style: 'short_story',
  difficulty: 'A2',
  length: 'short',
  bilingual: true,
  ...overrides
});

const storyJson = JSON.stringify({
  title: 'A glimpse of spring',
  body_en: 'I glimpsed a **detailed** garden.',
  body_zh: '我瞥见一座精致的花园。'
});

describe('story creation date formatting', () => {
  it('parses SQLite UTC timestamps before formatting the local calendar date', () => {
    const utc = new Date(Date.UTC(2026, 11, 19, 16, 30, 0));
    expect(formatStoryCreatedDate('2026-12-19 16:30:00')).toBe(formatLocalDate(utc));
    expect(formatStoryCreatedDate('2026-12-19T16:30:00.000Z')).toBe(formatLocalDate(utc));
  });

  it('keeps date-only legacy values and labels missing or invalid times as unknown', () => {
    expect(formatStoryCreatedDate('2026-12-19')).toBe('2026-12-19');
    expect(formatStoryCreatedDate(null)).toBe('日期未知');
    expect(formatStoryCreatedDate('')).toBe('日期未知');
    expect(formatStoryCreatedDate('not-a-date')).toBe('日期未知');
    expect(formatStoryCreatedDate('2026-02-30')).toBe('日期未知');
  });
});

describe('storyService structured streaming output', () => {
  let listeners: StreamListener[];

  beforeEach(() => {
    jest.clearAllMocks();
    (resolveAiConfig as jest.Mock).mockResolvedValue({
      apiKey: 'test',
      apiUrl: 'https://example.test/v1',
      model: 'step-3.5-flash',
      source: { apiKey: 'local', modelUrl: 'local' }
    });
    listeners = [];
    (ipcClient.onAiStream as jest.Mock).mockImplementation((listener: StreamListener) => {
      listeners.push(listener);
      return jest.fn();
    });
  });

  const emit = (payload: Record<string, unknown>): void => {
    for (const listener of listeners) listener(payload);
  };

  it('uses an available default model and reserves reasoning tokens without json_schema', async () => {
    const request = deferred<{ success: boolean; requestId: string }>();
    (ipcClient.performAIStream as jest.Mock).mockReturnValue(request.promise);
    const promise = generateStoryText(options());
    await waitFor(() => expect(ipcClient.performAIStream).toHaveBeenCalled());

    emit({ requestId: 'r1', type: 'delta', content: storyJson });
    emit({ requestId: 'r1', type: 'complete' });
    request.resolve({ success: true, requestId: 'r1' });
    await expect(promise).resolves.toMatchObject({ title: 'A glimpse of spring' });

    const requestData = (ipcClient.performAIStream as jest.Mock).mock.calls[0][0];
    expect(requestData.model).toBe('step-5');
    expect(requestData.max_tokens).toBeGreaterThanOrEqual(4096);
    expect(requestData.response_format).toBeUndefined();
  });

  it('isolates early events from concurrent story requests by requestId', async () => {
    const first = deferred<{ success: boolean; requestId: string }>();
    const second = deferred<{ success: boolean; requestId: string }>();
    (ipcClient.performAIStream as jest.Mock)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const firstPromise = generateStoryText(options({ words: ['first'] }));
    const secondPromise = generateStoryText(options({ words: ['second'] }));
    await flushMicrotasks();
    expect(ipcClient.performAIStream).toHaveBeenCalledTimes(2);

    emit({ requestId: 'r2', type: 'delta', content: storyJson });
    emit({ requestId: 'r1', type: 'delta', content: storyJson.replace('spring', 'summer') });
    second.resolve({ success: true, requestId: 'r2' });
    first.resolve({ success: true, requestId: 'r1' });
    await flushMicrotasks();
    emit({ requestId: 'r1', type: 'complete' });
    emit({ requestId: 'r2', type: 'complete' });

    await expect(firstPromise).resolves.toMatchObject({ title: 'A glimpse of summer' });
    await expect(secondPromise).resolves.toMatchObject({ title: 'A glimpse of spring' });
  });

  it('extracts JSON after prose, skips an invalid object, and repairs trailing commas', async () => {
    (ipcClient.performAIStream as jest.Mock).mockResolvedValue({ success: true, requestId: 'r1' });
    const raw = 'Here is the story: {not valid json}\n```json\n' +
      storyJson.replace(/}$/, ',\n}') + '\n```';
    const promise = generateStoryText(options());
    await flushMicrotasks();
    emit({ requestId: 'r1', type: 'delta', content: raw });
    emit({ requestId: 'r1', type: 'complete' });

    await expect(promise).resolves.toMatchObject({
      title: 'A glimpse of spring',
      bodyEn: 'I glimpsed a **detailed** garden.'
    });
  });

  it('rejects invalid JSON instead of saving a partial story', async () => {
    (ipcClient.performAIStream as jest.Mock).mockResolvedValue({ success: true, requestId: 'r1' });
    const promise = generateStoryText(options());
    const rejection = expect(promise).rejects.toThrow('解析模型 JSON 失败');
    await flushMicrotasks();
    emit({ requestId: 'r1', type: 'delta', content: '{"title": "truncated"' });
    emit({ requestId: 'r1', type: 'complete' });
    await rejection;
  });

  it('allows a model override and reports empty output without retired model advice', async () => {
    (ipcClient.performAIStream as jest.Mock).mockResolvedValue({ success: true, requestId: 'r1' });
    const promise = generateStoryText(options({ model: 'step-3.7-flash' }));
    const rejection = expect(promise).rejects.toThrow('模型返回为空');
    await flushMicrotasks();
    emit({ requestId: 'r1', type: 'complete' });
    await rejection;

    expect((ipcClient.performAIStream as jest.Mock).mock.calls[0][0].model).toBe('step-3.7-flash');
  });
});
