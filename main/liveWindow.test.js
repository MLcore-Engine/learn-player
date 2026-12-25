/** @jest-environment node */
const { EventEmitter } = require('events');
const {
  createLiveManager, sanitizeLiveSnapshot, fitPortraitSize, DEFAULT_LIVE_SETTINGS
} = require('./liveWindow');

const START_URL = 'file:///app/build/index.html';
const MEDIA_URL = 'http://127.0.0.1:6459/video?token=abc_DEF-123';

function snapshot(overrides = {}) {
  return {
    mediaUrl: MEDIA_URL, position: 12, duration: 100, playing: true, rate: 1,
    observedAt: 1700000000000, english: 'Hello', translation: '你好',
    selectedText: '', explanation: '', explaining: false,
    todaySeconds: 30, totalSeconds: 100, todayLearned: null, hidden: false,
    settings: { ...DEFAULT_LIVE_SETTINGS }, ...overrides
  };
}

class FakeWindow extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.destroyed = false;
    this.bounds = { x: 100, y: 80, width: 1500, height: 800 };
    this.normalBounds = { ...this.bounds };
    this.contentSize = { width: this.bounds.width - 16, height: this.bounds.height - 38 };
    this.minimum = { width: options.minWidth || 0, height: options.minHeight || 0 };
    this.aspect = 0;
    this.maximized = false;
    this.fullscreen = false;
    this.webContents = new EventEmitter();
    this.webContents.id = FakeWindow.nextId++;
    this.webContents.mainFrame = { routingId: FakeWindow.nextId, url: START_URL };
    this.webContents.send = jest.fn();
    this.webContents.isDestroyed = () => this.destroyed;
    this.webContents.setWindowOpenHandler = jest.fn(() => ({ action: 'deny' }));
    this.loadURL = jest.fn(async () => {});
  }
  get display() {
    return this._display || { workArea: { x: 0, y: 0, width: 1920, height: 1080 } };
  }
  getDisplay() { return this.display; }
  getBounds() { return { ...this.bounds }; }
  getNormalBounds() { return { ...this.normalBounds }; }
  getContentBounds() {
    const size = this.getContentSize();
    return { ...this.bounds, width: size.width, height: size.height };
  }
  getContentSize() { return { ...this.contentSize }; }
  setContentSize(width, height) {
    this.contentSize = { width, height };
    this.bounds = { ...this.bounds, width: width + 16, height: height + 38 };
    if (!this.maximized && !this.fullscreen) this.normalBounds = { ...this.bounds };
  }
  setBounds(bounds) {
    this.bounds = { ...bounds };
    this.contentSize = { width: bounds.width - 16, height: bounds.height - 38 };
    if (!this.maximized && !this.fullscreen) this.normalBounds = { ...bounds };
  }
  setMinimumSize(width, height) { this.minimum = { width, height }; }
  setAspectRatio(ratio) { this.aspect = ratio; }
  getAspectRatio() { return this.aspect; }
  isMaximized() { return this.maximized; }
  isFullScreen() { return this.fullscreen; }
  maximize() { this.maximized = true; }
  unmaximize() { this.maximized = false; }
  setFullScreen(value) { this.fullscreen = value; }
  isDestroyed() { return this.destroyed; }
  setMenu(menu) { this.menu = menu; }
  close() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('closed');
  }
}
FakeWindow.nextId = 1;

let BrowserWindow;
let ipcMain;
let screen;
let storeData;
let store;
let manager;
let host;
let outputs;
let stateListener;

beforeEach(() => {
  jest.useFakeTimers();
  outputs = [];
  BrowserWindow = jest.fn().mockImplementation((options) => {
    const window = new FakeWindow(options);
    outputs.push(window);
    return window;
  });
  ipcMain = new EventEmitter();
  ipcMain.handlers = new Map();
  ipcMain.handle = (name, handler) => ipcMain.handlers.set(name, handler);
  ipcMain.removeHandler = (name) => ipcMain.handlers.delete(name);
  screen = { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) };
  storeData = new Map();
  store = {
    get: jest.fn(key => storeData.get(key)),
    set: jest.fn((key, value) => storeData.set(key, value))
  };
  host = new FakeWindow({ minWidth: 1200, minHeight: 600 });
  stateListener = jest.fn();
  manager = createLiveManager({
    BrowserWindow, ipcMain, screen, store,
    isTrustedIpc: event => event?.sender === host.webContents && event?.senderFrame === host.webContents.mainFrame,
    getMainWindow: () => host,
    getStartUrl: () => START_URL,
    getVideoServerPort: () => 6459,
    onStateChange: stateListener
  });
  manager.register(host);
});

afterEach(() => {
  manager.dispose();
  jest.useRealTimers();
});

const event = () => ({ sender: host.webContents, senderFrame: host.webContents.mainFrame });
const invoke = (channel, payload, e = event()) => ipcMain.handlers.get(channel)(e, payload);
const outputEvent = () => ({
  sender: outputs[0].webContents,
  senderFrame: outputs[0].webContents.mainFrame
});
const readyOutput = () => ipcMain.emit('liveOutput:ready', outputEvent());

it('fits 9:16 content inside display work area including the native frame', () => {
  host.setBounds({ x: 0, y: 0, width: 1500, height: 800 });
  const size = fitPortraitSize(host, screen);
  expect(size.width * 16).toBeCloseTo(size.height * 9);
  expect(size.width + 16).toBeLessThanOrEqual(1920);
  expect(size.height + 38).toBeLessThanOrEqual(1080);
  expect(size.height).toBeGreaterThan(size.width);
});

it('restores desktop bounds, min sizes and aspect ratio after portrait mode', async () => {
  host.setAspectRatio(1.5);
  const original = host.getBounds();
  expect((await invoke('setLiveMode', 'portrait')).state.mode).toBe('portrait');
  expect(host.getContentSize().width * 16).toBeCloseTo(host.getContentSize().height * 9);
  expect(host.minimum.width).toBeLessThan(1200);
  expect(host.minimum.height).toBeLessThan(600);
  expect(host.getAspectRatio()).toBeCloseTo(9 / 16);
  expect((await invoke('setLiveMode', 'desktop')).state.mode).toBe('desktop');
  expect(host.getBounds()).toEqual(original);
  expect(host.minimum).toEqual({ width: 1200, height: 600 });
  expect(host.getAspectRatio()).toBe(1.5);
});

it('temporarily leaves maximize/fullscreen for portrait and restores those states', async () => {
  host.maximized = true;
  host.fullscreen = true;
  await invoke('setLiveMode', 'portrait');
  expect(host.isMaximized()).toBe(false);
  expect(host.isFullScreen()).toBe(false);
  expect(host.getContentSize().width * 16).toBeCloseTo(host.getContentSize().height * 9);
  await invoke('setLiveMode', 'desktop');
  expect(host.isMaximized()).toBe(true);
  expect(host.isFullScreen()).toBe(true);
});

it('restores a valid saved portrait mode and only persists whitelisted state', async () => {
  manager.dispose();
  storeData.set('liveMode', 'portrait');
  storeData.set('liveSettings', { privacy: true, showStats: false, apiKey: 'secret', mediaUrl: 'file:///secret' });
  storeData.set('livePortraitSize', { width: 360, height: 640 });
  manager = createLiveManager({
    BrowserWindow, ipcMain, screen, store,
    isTrustedIpc: event => event?.sender === host.webContents,
    getMainWindow: () => host, getStartUrl: () => START_URL, getVideoServerPort: () => 6459
  });
  manager.register(host);
  expect(manager.getState()).toMatchObject({
    mode: 'portrait', outputOpen: false,
    settings: { ...DEFAULT_LIVE_SETTINGS, privacy: true, showStats: false }
  });
  await invoke('setLiveSettings', { privacy: false, unknown: true });
  expect(storeData.get('liveSettings')).toEqual({ ...DEFAULT_LIVE_SETTINGS, showStats: false });
  const persisted = JSON.stringify([...storeData.entries()]);
  expect(persisted).not.toContain('secret');
  expect(persisted).not.toContain('file:///');
  expect(storeData.has('liveOutputOpen')).toBe(false);
});

it('keeps the persisted camera layout and legacy reserve switch consistent', async () => {
  expect((await invoke('setLiveSettings', { reserveCamera: true })).state.settings).toMatchObject({
    reserveCamera: true, cameraLayout: 'reserve'
  });
  expect((await invoke('setLiveSettings', { cameraLayout: 'pip' })).state.settings).toMatchObject({
    reserveCamera: true, cameraLayout: 'pip'
  });
  expect((await invoke('setLiveSettings', { cameraLayout: 'off' })).state.settings).toMatchObject({
    reserveCamera: false, cameraLayout: 'off'
  });
  expect(storeData.get('liveSettings')).toMatchObject({ cameraLayout: 'off', reserveCamera: false });
});

it('rejects invalid modes, non-boolean settings and untrusted host IPC', async () => {
  expect((await invoke('setLiveMode', 'fullscreen')).success).toBe(false);
  expect((await invoke('setLiveSettings', { privacy: 'yes' })).success).toBe(false);
  expect((await invoke('setLiveSettings', { cameraLayout: 'fullscreen' })).success).toBe(false);
  expect(invoke('getLiveState', undefined, { sender: outputs[0]?.webContents || {} }).success).toBe(false);
  expect(manager.getState().settings.privacy).toBe(false);
});

describe('snapshot allowlist and output transport', () => {
  it('allows only presentation fields and loopback token media URLs', () => {
    const clean = sanitizeLiveSnapshot(snapshot({ apiKey: 'secret', sourcePath: '/private/video.mp4' }), () => 6459);
    expect(clean).toEqual(snapshot());
    expect(sanitizeLiveSnapshot(snapshot({ mediaUrl: 'file:///private/video.mp4' }), () => 6459)).toBeNull();
    expect(sanitizeLiveSnapshot(snapshot({ mediaUrl: 'http://evil.example/video?token=abc' }), () => 6459)).toBeNull();
    expect(sanitizeLiveSnapshot(snapshot({ mediaUrl: 'http://127.0.0.1:9999/video?token=abc' }), () => 6459)).toBeNull();
    expect(sanitizeLiveSnapshot(snapshot({ mediaUrl: 'http://user:pass@127.0.0.1:6459/video?token=abc' }), () => 6459)).toBeNull();
    expect(sanitizeLiveSnapshot(snapshot({ mediaUrl: `${MEDIA_URL}&path=/private` }), () => 6459)).toBeNull();
    expect(sanitizeLiveSnapshot(snapshot({ english: 42 }), () => 6459)).toBeNull();
    expect(sanitizeLiveSnapshot(snapshot({ position: Infinity }), () => 6459)).toBeNull();
    expect(sanitizeLiveSnapshot(snapshot({ hidden: 'yes' }), () => 6459)).toBeNull();
    expect(sanitizeLiveSnapshot(snapshot({ todayLearned: 1.5 }), () => 6459)).toBeNull();
    expect(sanitizeLiveSnapshot(snapshot({ explanation: 'a'.repeat(24001) }), () => 6459).explanation).toHaveLength(24000);
  });

  it('allowlists showcase data and never forwards unrevealed review answers or blind story text', () => {
    const clean = sanitizeLiveSnapshot(snapshot({ showcase: {
      feature: 'review', reviewCard: { question: 'agree', answer: 'private answer', revealed: false, sourcePath: '/private/file' },
      story: { title: 'secret', english: 'private story', translation: '私密', blind: true },
      records: ['agree'], videoPath: '/private/test.mp4'
    } }), () => 6459);
    expect(clean.showcase.reviewCard).toEqual({ question: 'agree', answer: '', revealed: false });
    expect(clean.showcase.story).toEqual({ title: '', english: '', translation: '', blind: true });
    expect(clean.showcase).not.toHaveProperty('videoPath');
    expect(sanitizeLiveSnapshot(snapshot({ showcase: { feature: 'settings' } }), () => 6459)).toBeNull();
  });

  it('starts, stops and exposes the capability-scoped browser source through trusted host IPC', async () => {
    manager.dispose();
    const token = 'a'.repeat(64);
    let browserUrl = null;
    const browserServer = {
      start: jest.fn(async () => {
        browserUrl = `http://127.0.0.1:8765/live/${token}/`;
        return browserUrl;
      }),
      stop: jest.fn(() => { browserUrl = null; }),
      update: jest.fn(),
      getUrl: jest.fn(() => browserUrl)
    };
    manager = createLiveManager({
      BrowserWindow, ipcMain, screen, store,
      isTrustedIpc: event => event?.sender === host.webContents,
      getMainWindow: () => host, getStartUrl: () => START_URL,
      getVideoServerPort: () => 6459, browserServer
    });
    manager.register(host);
    expect(manager.getState()).toMatchObject({ browserOutputOpen: false, browserOutputUrl: null });

    const opened = await invoke('setLiveBrowserOutputOpen', true);
    expect(opened).toMatchObject({
      success: true,
      state: { browserOutputOpen: true, browserOutputUrl: browserUrl }
    });
    expect(browserServer.start).toHaveBeenCalledTimes(1);
    expect(browserServer.update).toHaveBeenCalledWith(null);

    const closed = await invoke('setLiveBrowserOutputOpen', false);
    expect(closed).toMatchObject({
      success: true,
      state: { browserOutputOpen: false, browserOutputUrl: null }
    });
    expect(browserServer.stop).toHaveBeenCalledTimes(1);
    expect(invoke('setLiveBrowserOutputOpen', true, { sender: outputs[0]?.webContents || {} }).success).toBe(false);
  });

  it('forwards structured sentence, review and plan presentation fields while dropping unknown values', () => {
    const clean = sanitizeLiveSnapshot(snapshot({ showcase: {
      feature: 'plan',
      sentence: {
        text: 'A sentence.', start: 1, end: 3, saved: true,
        loopMode: 'sentence', loopCount: 5, loopsDone: 2, autoPause: true, hidden: 'drop'
      },
      reviewCard: {
        question: 'agree', answer: 'secret answer', revealed: true,
        ratingLabels: ['忘记', '模糊', '记得', '熟练'], nextReview: '2026-12-26', interval: 6, repetitions: 2,
        sourcePath: '/private/file'
      },
      plan: {
        days: 7, progress: 43, goal: '每天学习', completedDates: ['2026-12-24', 'bad', '2026-12-25'],
        todayChecked: true, dailyFocus: ['复习 20 个词'], recommendations: ['睡前复盘'], dueCount: 12
      }
    } }), () => 6459);
    expect(clean.showcase.sentence).toEqual({
      text: 'A sentence.', start: 1, end: 3, saved: true,
      loopMode: 'sentence', loopCount: 5, loopsDone: 2, autoPause: true
    });
    expect(clean.showcase.reviewCard).toEqual({
      question: 'agree', answer: 'secret answer', revealed: true,
      ratingLabels: ['忘记', '模糊', '记得', '熟练'], nextReview: '2026-12-26', interval: 6, repetitions: 2
    });
    expect(clean.showcase.plan).toMatchObject({
      days: 7, progress: 43, goal: '每天学习', completedDates: ['2026-12-24', '2026-12-25'],
      todayChecked: true, dailyFocus: ['复习 20 个词'], recommendations: ['睡前复盘'], dueCount: 12
    });
  });

  it('opens an isolated 9:16 output window with no menu and no host bridge', async () => {
    const result = await invoke('setLiveOutputOpen', true);
    expect(result.state.outputOpen).toBe(true);
    const output = outputs[0];
    expect(output.options.title).toBe('LEP · 直播输出');
    expect(output.menu).toBeNull();
    expect(output.options.webPreferences).toMatchObject({
      sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false
    });
    expect(output.options.webPreferences.preload).toMatch(/liveOutputPreload\.js$/);
    expect(output.webContents.setWindowOpenHandler).toHaveReturnedWith({ action: 'deny' });
    expect(output.loadURL).toHaveBeenCalledWith(START_URL);
    expect(output.getContentSize().width * 16).toBeCloseTo(output.getContentSize().height * 9);
    const preventDefault = jest.fn();
    output.webContents.emit('will-navigate', { preventDefault }, 'https://evil.example');
    expect(preventDefault).toHaveBeenCalled();
  });

  it('coalesces snapshot sends and flushes the latest snapshot on every ready handshake', async () => {
    await invoke('setLiveOutputOpen', true);
    ipcMain.emit('publishLiveSnapshot', event(), snapshot({ position: 1 }));
    ipcMain.emit('publishLiveSnapshot', event(), snapshot({ position: 2 }));
    expect(outputs[0].webContents.send).not.toHaveBeenCalled();
    readyOutput();
    expect(outputs[0].webContents.send).toHaveBeenCalledWith('liveOutput:snapshot', snapshot({ position: 2 }));
    jest.advanceTimersByTime(120);
    expect(outputs[0].webContents.send).toHaveBeenCalledTimes(1);
    readyOutput();
    expect(outputs[0].webContents.send).toHaveBeenCalledTimes(2);
    ipcMain.emit('publishLiveSnapshot', event(), snapshot({ position: 3, mediaUrl: 'file:///secret' }));
    jest.advanceTimersByTime(120);
    expect(outputs[0].webContents.send).toHaveBeenCalledTimes(2);
  });

  it('rejects ready from the host, stale output and subframes', async () => {
    await invoke('setLiveOutputOpen', true);
    ipcMain.emit('liveOutput:ready', event());
    expect(outputs[0].webContents.send).not.toHaveBeenCalled();
    const stale = outputEvent();
    const real = outputEvent();
    ipcMain.emit('liveOutput:ready', { ...stale, senderFrame: { routingId: 999 } });
    expect(outputs[0].webContents.send).not.toHaveBeenCalled();
    ipcMain.emit('liveOutput:ready', real);
    expect(outputs[0].webContents.send).toHaveBeenCalledWith('liveOutput:snapshot', null);
  });

  it('cleans output state on native close and closes output with the host', async () => {
    await invoke('setLiveOutputOpen', true);
    await invoke('setLiveOutputOpen', true);
    expect(outputs).toHaveLength(1);
    outputs[0].close();
    expect(manager.getState().outputOpen).toBe(false);
    await invoke('setLiveOutputOpen', true);
    const output = outputs[1];
    host.close();
    expect(output.isDestroyed()).toBe(true);
    expect(manager.getState().outputOpen).toBe(false);
    expect(storeData.has('liveSnapshot')).toBe(false);
  });
});
