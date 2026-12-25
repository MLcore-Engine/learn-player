/** @jest-environment node */
const mockIpcRenderer = {
  send: jest.fn(), on: jest.fn(), removeListener: jest.fn()
};
const mockExpose = jest.fn();
jest.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: mockExpose },
  ipcRenderer: mockIpcRenderer
}));
require('./liveOutputPreload');
const [exposedName, api] = mockExpose.mock.calls[0];

beforeEach(() => jest.clearAllMocks());

it('exposes only the audience snapshot listener and ready handshake', () => {
  expect(exposedName).toBe('lepLiveOutput');
  expect(Object.keys(api).sort()).toEqual(['onSnapshot', 'ready']);
  expect(api).not.toHaveProperty('invoke');
  expect(api).not.toHaveProperty('send');
  expect(api).not.toHaveProperty('electronAPI');
  const listener = jest.fn();
  const cleanup = api.onSnapshot(listener);
  const [channel, wrapped] = mockIpcRenderer.on.mock.calls[0];
  expect(channel).toBe('liveOutput:snapshot');
  const snapshot = { english: 'hello' };
  wrapped({}, snapshot);
  expect(listener).toHaveBeenCalledWith(snapshot);
  api.ready();
  expect(mockIpcRenderer.send).toHaveBeenCalledWith('liveOutput:ready');
  cleanup();
  expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('liveOutput:snapshot', wrapped);
});
