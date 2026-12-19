/** @jest-environment node */
const mockIpcRenderer = {
  invoke: jest.fn(),
  send: jest.fn(),
  on: jest.fn(),
  removeListener: jest.fn(),
  removeAllListeners: jest.fn()
};
const mockExposeInMainWorld = jest.fn();

jest.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: mockExposeInMainWorld },
  ipcRenderer: mockIpcRenderer
}));

require('../preload');
const api = mockExposeInMainWorld.mock.calls.find(([name]) => name === 'electronAPI')[1];

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockIpcRenderer.invoke.mockResolvedValue({ success: true });
});

afterEach(() => jest.restoreAllMocks());

it('never logs IPC arguments or error details that may contain credentials', async () => {
  await api.invoke('generateTTS', { text: 'hello', apiKey: 'renderer-secret' });
  mockIpcRenderer.invoke.mockRejectedValueOnce(new Error('request failed with renderer-secret'));
  await expect(api.invoke('performAIRequest', { requestData: { messages: [] } })).rejects.toMatchObject({
    message: 'request failed with renderer-secret'
  });

  const logged = JSON.stringify([
    ...console.log.mock.calls,
    ...console.warn.mock.calls,
    ...console.error.mock.calls
  ]);
  expect(logged).not.toContain('renderer-secret');
});
