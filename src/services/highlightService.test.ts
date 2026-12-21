import { ipcClient } from './ipcClient';
import { findCachedExplanation, saveExplanationCache } from './highlightService';
import { EXPLANATION_PROMPT_VERSION } from '../types/ai';
import type { ExplanationCacheIdentity } from '../types/ai';

jest.mock('./ipcClient', () => ({
  ipcClient: {
    isAvailable: () => true,
    findHighlight: jest.fn(),
    getExplanationCache: jest.fn(),
    saveExplanationCache: jest.fn()
  }
}));

const mockFind = (ipcClient as unknown as { findHighlight: jest.Mock }).findHighlight;
const mockGetCache = (ipcClient as unknown as { getExplanationCache: jest.Mock }).getExplanationCache;
const mockSaveCache = (ipcClient as unknown as { saveExplanationCache: jest.Mock }).saveExplanationCache;

const identity: ExplanationCacheIdentity = {
  context: { sentence: 'The bank was closed.', before: 'We walked downtown.', after: 'So we went home.' },
  language: 'zh',
  model: 'step-5',
  promptVersion: EXPLANATION_PROMPT_VERSION,
  origin: 'ai',
  lookupKind: 'word'
};

beforeEach(() => {
  jest.clearAllMocks();
});

describe('findCachedExplanation', () => {
  it('queries only the explicit context/language/model/prompt/origin cache', async () => {
    mockGetCache.mockResolvedValue({ cacheKey: 'key', explanation: '**bank** 银行' });

    await expect(findCachedExplanation('/v/a.mp4', 'bank', identity)).resolves.toBe('**bank** 银行');
    expect(mockGetCache).toHaveBeenCalledWith({ videoPath: '/v/a.mp4', text: 'bank', ...identity });
    expect(mockFind).not.toHaveBeenCalled();
  });

  it('never falls back to a legacy highlight explanation', async () => {
    mockFind.mockResolvedValue({ id: '1', original_text: 'bank', explanation: '旧中文讲解' });
    mockGetCache.mockResolvedValue(null);

    await expect(findCachedExplanation('/v/a.mp4', 'bank', identity)).resolves.toBeNull();
    expect(mockFind).not.toHaveBeenCalled();
  });

  it.each([null, { error: '数据库未初始化' }, { cacheKey: 'key', explanation: '' }, { cacheKey: 'key', explanation: '  \n ' }])(
    'treats an empty/error cache result as a miss: %p',
    async (result) => {
      mockGetCache.mockResolvedValue(result);
      await expect(findCachedExplanation('/v/a.mp4', 'bank', identity)).resolves.toBeNull();
    }
  );

  it('degrades cache IPC failures to a miss', async () => {
    mockGetCache.mockRejectedValue(new Error('boom'));
    await expect(findCachedExplanation('/v/a.mp4', 'bank', identity)).resolves.toBeNull();
  });

  it('does not issue IPC for empty text and normalizes an absent video path', async () => {
    await expect(findCachedExplanation('/v/a.mp4', '   ', identity)).resolves.toBeNull();
    expect(mockGetCache).not.toHaveBeenCalled();

    mockGetCache.mockResolvedValue(null);
    await findCachedExplanation('', 'bank', identity);
    expect(mockGetCache).toHaveBeenCalledWith({ videoPath: '', text: 'bank', ...identity });
  });
});

describe('saveExplanationCache', () => {
  it('returns the atomic cache + learning result', async () => {
    mockSaveCache.mockResolvedValue({ success: true, cacheKey: 'key', highlight: { id: 'h1' } });
    const payload = { videoPath: '/v/a.mp4', text: 'bank', ...identity, explanation: '银行', startTime: 12 };

    await expect(saveExplanationCache(payload)).resolves.toMatchObject({ success: true, cacheKey: 'key' });
    expect(mockSaveCache).toHaveBeenCalledWith(payload);
  });

  it('degrades cache write failures without throwing', async () => {
    mockSaveCache.mockRejectedValue(new Error('disk full'));
    await expect(saveExplanationCache({
      videoPath: '/v/a.mp4', text: 'bank', ...identity, explanation: '银行'
    })).resolves.toEqual({ error: 'disk full' });
  });
});
