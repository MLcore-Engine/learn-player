/** @jest-environment node */
const fs = require('fs');
const os = require('os');
const path = require('path');

const mockSafeStorage = {
  isEncryptionAvailable: jest.fn(() => true),
  encryptString: jest.fn(text => Buffer.from(`encrypted:${text}`).toString('base64')),
  decryptString: jest.fn(value => Buffer.from(value, 'base64').toString('utf8').replace(/^encrypted:/, ''))
};

jest.mock('electron', () => ({
  app: { getPath: () => require('os').tmpdir(), on: () => {} },
  safeStorage: mockSafeStorage
}));
jest.mock('axios', () => ({ post: jest.fn(async () => ({ data: { ok: true } })) }));

const axios = require('axios');
const { registerIpcHandlers } = require('./ipc');
const { resetMediaAccess, resolveGeneratedAudioFile } = require('./services/mediaAccess');

let dir;
let handlers;
let storeData;
let sender;
let state;
let dialog;

beforeEach(() => {
  jest.clearAllMocks();
  mockSafeStorage.isEncryptionAvailable.mockReturnValue(true);
  mockSafeStorage.encryptString.mockImplementation(text => Buffer.from(`encrypted:${text}`).toString('base64'));
  mockSafeStorage.decryptString.mockImplementation(value => Buffer.from(value, 'base64').toString('utf8').replace(/^encrypted:/, ''));
  axios.post.mockResolvedValue({ data: { ok: true } });
  resetMediaAccess();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lep-ipc-security-'));
  handlers = new Map();
  storeData = new Map();
  sender = { send: jest.fn(), once: jest.fn(), isDestroyed: () => false };
  state = { db: null, mainWindow: { webContents: sender } };
  dialog = { showSaveDialog: jest.fn(async () => ({ canceled: true })) };
  const store = {
    get: key => storeData.get(key),
    set: (key, value) => storeData.set(key, value),
    delete: key => storeData.delete(key)
  };
  registerIpcHandlers({
    app: { getPath: name => name === 'userData' ? dir : dir, on: () => {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), on: () => {} },
    dialog,
    store,
    state
  });
});

afterEach(() => {
  resetMediaAccess();
  fs.rmSync(dir, { recursive: true, force: true });
});

const trustedEvent = () => ({ sender });
const invoke = (channel, payload, event = trustedEvent()) => handlers.get(channel)(event, payload);

describe('IPC credential and audio boundaries', () => {
  it('returns status only and uses the main-process credential for AI requests', async () => {
    expect(invoke('saveApiKey', { apiKey: 'stored-secret', modelUrl: 'https://api.stepfun.com/v1/chat/completions' }).success).toBe(true);
    const status = invoke('getApiKey');
    expect(status).toMatchObject({ success: true, hasApiKey: true, credentialStorage: 'safeStorage' });
    expect(status).not.toHaveProperty('apiKey');
    expect(JSON.stringify(status)).not.toContain('stored-secret');

    await invoke('performAIRequest', {
      requestData: { model: 'step-5', messages: [] },
      apiUrl: 'https://evil.example/steal',
      apiKey: 'renderer-secret'
    });
    expect(axios.post).toHaveBeenCalledTimes(1);
    const [url, , options] = axios.post.mock.calls[0];
    expect(url).toBe('https://api.stepfun.com/v1/chat/completions');
    expect(options.headers.Authorization).toBe('Bearer stored-secret');
    expect(JSON.stringify(axios.post.mock.calls[0])).not.toContain('renderer-secret');
  });

  it('records the exact TTS output produced by the main process', async () => {
    invoke('saveApiKey', { apiKey: 'stored-secret' });
    axios.post.mockResolvedValue({ data: Buffer.from('audio') });
    const generated = await invoke('generateTTS', { text: 'hello', format: 'mp3' });
    expect(generated).toMatchObject({ success: true, size: 5, format: 'mp3' });
    expect(fs.existsSync(generated.filePath)).toBe(true);
    expect(() => resolveGeneratedAudioFile(generated.filePath, { storiesDir: path.join(dir, 'stories') })).not.toThrow();
    expect(await invoke('readAudioFile', generated.filePath)).toMatchObject({ success: true, size: 5 });
  });

  it('rejects privileged calls from an untrusted sender', async () => {
    const result = invoke('getApiKey', undefined, { sender: {} });
    expect(result).toEqual({ success: false, error: '不受信任的 IPC 来源' });
  });

  it('applies the same source constraint to every story handler', () => {
    const event = { sender: {} };
    for (const [channel, payload] of [
      ['saveStory', { bodyEn: 'story' }],
      ['updateStoryAudio', { id: 1, audioPath: '/private.mp3' }],
      ['getStories', {}],
      ['getStory', { id: 1 }],
      ['deleteStory', { id: 1 }]
    ]) {
      expect(invoke(channel, payload, event)).toEqual({ error: '不受信任的 IPC 来源' });
    }
  });

  it('refuses to issue a media URL for an arbitrary path', async () => {
    const arbitrary = path.join(dir, 'private.mp4');
    fs.writeFileSync(arbitrary, 'private');
    await expect(invoke('getVideoHttpUrl', arbitrary)).rejects.toThrow('未授权');
  });

  it('reads only controlled or registered audio and validates downloads before opening a dialog', async () => {
    const storiesDir = path.join(dir, 'stories');
    fs.mkdirSync(storiesDir);
    const allowed = path.join(storiesDir, 'tts_123_abc.mp3');
    fs.writeFileSync(allowed, 'audio');
    expect(await invoke('readAudioFile', allowed)).toMatchObject({ success: true, size: 5 });

    const arbitrary = path.join(dir, 'private.mp3');
    fs.writeFileSync(arbitrary, 'private');
    expect(await invoke('readAudioFile', arbitrary)).toMatchObject({ success: false });
    expect(await invoke('downloadStoryFile', { sourcePath: arbitrary, suggestedName: 'private.mp3' })).toMatchObject({ success: false });
    expect(dialog.showSaveDialog).not.toHaveBeenCalled();
  });
});
