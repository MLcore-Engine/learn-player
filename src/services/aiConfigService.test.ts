import { ipcClient } from './ipcClient';
import { resolveAiConfig } from './aiConfigService';

jest.mock('./ipcClient', () => ({
  ipcClient: {
    isAvailable: jest.fn(),
    getApiKey: jest.fn()
  }
}));

const mockIpc = ipcClient as unknown as { isAvailable: jest.Mock; getApiKey: jest.Mock };

beforeEach(() => {
  jest.clearAllMocks();
  mockIpc.isAvailable.mockReturnValue(true);
  mockIpc.getApiKey.mockResolvedValue({
    success: true,
    hasApiKey: true,
    modelUrl: 'https://api.stepfun.com/v1/chat/completions',
    source: { apiKey: 'store', modelUrl: 'store' },
    credentialStorage: 'safeStorage'
  });
});

it('keeps the credential in the main process even when a renderer-side key is supplied', async () => {
  const config = await resolveAiConfig({ apiKey: 'renderer-secret', requireApiKey: true });
  expect(config.apiKey).toBe('');
  expect(config.hasApiKey).toBe(true);
  expect(config.apiUrl).toBe('https://api.stepfun.com/v1/chat/completions');
  expect(JSON.stringify(config)).not.toContain('renderer-secret');
});

it('reports a missing main-process credential instead of sending a renderer key', async () => {
  mockIpc.getApiKey.mockResolvedValue({ success: true, hasApiKey: false });
  await expect(resolveAiConfig({ apiKey: 'renderer-secret', requireApiKey: true })).rejects.toThrow('未设置API Key');
});

it('preserves explicit credentials for the non-Electron browser fallback only', async () => {
  mockIpc.isAvailable.mockReturnValue(false);
  const config = await resolveAiConfig({ apiKey: 'browser-secret', apiUrl: 'https://example.test/v1', requireApiKey: true });
  expect(config.apiKey).toBe('browser-secret');
  expect(config.hasApiKey).toBe(true);
  expect(mockIpc.getApiKey).not.toHaveBeenCalled();
});
