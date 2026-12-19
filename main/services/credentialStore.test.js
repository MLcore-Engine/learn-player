/** @jest-environment node */
const crypto = require('crypto');

const mockSafeStorage = {
  isEncryptionAvailable: jest.fn(),
  encryptString: jest.fn(),
  decryptString: jest.fn()
};

jest.mock('electron', () => ({ safeStorage: mockSafeStorage }));

const {
  resolveAiConfig,
  getApiKeyStatus,
  saveApiKey,
  redactSecret
} = require('./credentialStore');

function makeStore(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    get: key => data.get(key),
    set: (key, value) => data.set(key, value),
    delete: key => data.delete(key),
    data
  };
}

function legacyEncrypt(text) {
  const secret = crypto.createHash('sha256').update('lep-very-secret-key-replace-me').digest('base64').substring(0, 32);
  const iv = Buffer.from('lepinitialvector', 'utf8');
  const cipher = crypto.createCipheriv('aes-256-cbc', Buffer.from(secret), iv);
  return cipher.update(text, 'utf8', 'hex') + cipher.final('hex');
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSafeStorage.isEncryptionAvailable.mockReturnValue(true);
  mockSafeStorage.encryptString.mockImplementation(text => Buffer.from(`encrypted:${text}`).toString('base64'));
  mockSafeStorage.decryptString.mockImplementation(value => Buffer.from(value, 'base64').toString('utf8').replace(/^encrypted:/, ''));
});

describe('safeStorage credential migration', () => {
  it('stores only safeStorage ciphertext and exposes status without the key', () => {
    const store = makeStore();
    expect(saveApiKey(store, { apiKey: 'test-secret', modelUrl: 'https://api.stepfun.com/v1/chat/completions' })).toEqual({ success: true, warning: null });
    expect(store.get('safeStorageApiKey')).toBeTruthy();
    expect(store.get('safeStorageApiKey')).not.toContain('test-secret');
    expect(store.get('encryptedApiKey')).toBeUndefined();

    const status = getApiKeyStatus(store);
    expect(status).toMatchObject({ success: true, hasApiKey: true, credentialStorage: 'safeStorage' });
    expect(status).not.toHaveProperty('apiKey');
    expect(JSON.stringify(status)).not.toContain('test-secret');
  });

  it('deletes the legacy value only after a verified safeStorage round trip', () => {
    const store = makeStore({ encryptedApiKey: legacyEncrypt('legacy-secret') });
    expect(getApiKeyStatus(store)).toMatchObject({ hasApiKey: true, credentialStorage: 'safeStorage' });
    expect(store.get('encryptedApiKey')).toBeUndefined();
    expect(store.get('safeStorageApiKey')).toBeTruthy();
    expect(resolveAiConfig(store).apiKey).toBe('legacy-secret');
  });

  it('keeps the old credential usable and preserved when safeStorage is unavailable', () => {
    const legacy = legacyEncrypt('legacy-secret');
    const store = makeStore({ encryptedApiKey: legacy });
    mockSafeStorage.isEncryptionAvailable.mockReturnValue(false);

    expect(() => saveApiKey(store, { apiKey: 'replacement' })).toThrow('系统安全存储当前不可用');
    expect(store.get('encryptedApiKey')).toBe(legacy);
    const status = getApiKeyStatus(store);
    expect(status).toMatchObject({ hasApiKey: true, credentialStorage: 'legacy' });
    expect(status.warning).toContain('原配置已保留');
    expect(store.get('encryptedApiKey')).toBe(legacy);
    expect(resolveAiConfig(store).apiKey).toBe('legacy-secret');
  });

  it('does not delete legacy data when migration verification fails', () => {
    const legacy = legacyEncrypt('legacy-secret');
    const store = makeStore({ encryptedApiKey: legacy });
    mockSafeStorage.decryptString.mockReturnValue('wrong-key');
    const status = getApiKeyStatus(store);
    expect(status).toMatchObject({ hasApiKey: true, credentialStorage: 'legacy' });
    expect(status.warning).toContain('迁移未完成');
    expect(store.get('encryptedApiKey')).toBe(legacy);
    expect(store.get('safeStorageApiKey')).toBeUndefined();
  });

  it('preserves a corrupt secure value and reports an error instead of clearing it', () => {
    const store = makeStore({ safeStorageApiKey: 'corrupt' });
    mockSafeStorage.decryptString.mockImplementation(() => { throw new Error('decrypt failed'); });
    expect(() => getApiKeyStatus(store)).toThrow('原配置已保留');
    expect(store.get('safeStorageApiKey')).toBe('corrupt');
  });

  it('restores the previous secure key if saving a replacement fails verification', () => {
    const store = makeStore();
    saveApiKey(store, { apiKey: 'old-secret' });
    const previous = store.get('safeStorageApiKey');
    mockSafeStorage.decryptString.mockReturnValue('wrong-key');
    expect(() => saveApiKey(store, { apiKey: 'new-secret' })).toThrow('原配置已保留');
    expect(store.get('safeStorageApiKey')).toBe(previous);
    mockSafeStorage.decryptString.mockImplementation(value => Buffer.from(value, 'base64').toString('utf8').replace(/^encrypted:/, ''));
    expect(resolveAiConfig(store).apiKey).toBe('old-secret');
  });

  it('preserves the saved key when changing only the API URL or submitting a blank key', () => {
    const store = makeStore();
    saveApiKey(store, { apiKey: 'old-secret' });
    const previous = store.get('safeStorageApiKey');
    expect(saveApiKey(store, { modelUrl: 'https://example.test/v1/chat/completions' }).success).toBe(true);
    expect(saveApiKey(store, { apiKey: '  ' }).success).toBe(true);
    expect(store.get('safeStorageApiKey')).toBe(previous);
    expect(resolveAiConfig(store)).toMatchObject({ apiKey: 'old-secret', modelUrl: 'https://example.test/v1/chat/completions' });
  });

  it('validates the new model URL before changing the saved key', () => {
    const store = makeStore();
    saveApiKey(store, { apiKey: 'old-secret' });
    expect(() => saveApiKey(store, { apiKey: 'replacement', modelUrl: 'not a URL' })).toThrow('有效的 HTTP 或 HTTPS');
    expect(resolveAiConfig(store).apiKey).toBe('old-secret');
  });

  it('clears both formats only on an explicit clear request', () => {
    const store = makeStore({ safeStorageApiKey: 'secure', encryptedApiKey: legacyEncrypt('legacy-secret') });
    expect(saveApiKey(store, { apiKey: '' }).success).toBe(true);
    expect(store.get('safeStorageApiKey')).toBe('secure');
    expect(store.get('encryptedApiKey')).toBeTruthy();
    expect(saveApiKey(store, { clearApiKey: true }).success).toBe(true);
    expect(store.get('safeStorageApiKey')).toBeUndefined();
    expect(store.get('encryptedApiKey')).toBeUndefined();
  });

  it('redacts credentials from error messages', () => {
    expect(redactSecret('request failed with test-secret', 'test-secret')).toBe('request failed with [redacted]');
  });
});
