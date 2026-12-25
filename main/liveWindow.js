/**
 * Live-mode geometry, host IPC and the isolated audience output window.
 * This module deliberately owns no snapshots in persistent storage: only mode,
 * boolean settings and validated window geometry are written to electron-store.
 */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const PORTRAIT_RATIO = 9 / 16;
const DESKTOP_MIN = { width: 1200, height: 600 };
const PORTRAIT_MIN = { width: 270, height: 480 };
const MAX_MEDIA_URL_LENGTH = 512;
const SNAPSHOT_INTERVAL_MS = 120;
const SETTING_KEYS = ['safeMargins', 'showTranslation', 'showStats', 'reserveCamera', 'cameraLayout', 'privacy'];
const CAMERA_LAYOUTS = new Set(['off', 'reserve', 'pip']);
const TEXT_LIMITS = {
  english: 4000,
  translation: 4000,
  selectedText: 4000,
  explanation: 24000
};
const NUMBER_LIMITS = {
  position: 7 * 24 * 3600,
  duration: 7 * 24 * 3600,
  rate: 16,
  observedAt: Number.MAX_SAFE_INTEGER,
  todaySeconds: 1e9,
  totalSeconds: 1e9,
  todayLearned: 1e9
};

const DEFAULT_LIVE_SETTINGS = {
  safeMargins: true,
  showTranslation: true,
  showStats: true,
  reserveCamera: false,
  cameraLayout: 'off',
  privacy: false
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeSettings(value) {
  if (!isPlainObject(value)) return null;
  const result = {};
  for (const key of SETTING_KEYS) {
    if (value[key] === undefined) continue;
    if (key === 'cameraLayout') {
      if (!CAMERA_LAYOUTS.has(value[key])) return null;
      result[key] = value[key];
      continue;
    }
    if (typeof value[key] !== 'boolean') return null;
    result[key] = value[key];
  }
  return result;
}

function isMode(value) {
  return value === 'desktop' || value === 'portrait';
}

function positiveSize(value, min = 1, max = 10000) {
  if (!isPlainObject(value)) return null;
  const width = Number(value.width);
  const height = Number(value.height);
  if (!Number.isInteger(width) || !Number.isInteger(height)) return null;
  if (width < min || height < min || width > max || height > max) return null;
  return { width, height };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function getDisplayWorkArea(window, screen) {
  try {
    const display = (window?.getBounds && screen?.getDisplayMatching?.(window.getBounds()))
      || window?.getDisplay?.() || screen?.getPrimaryDisplay?.();
    return display?.workArea || screen?.getPrimaryDisplay?.().workArea || {
      x: 0, y: 0, width: 1920, height: 1080
    };
  } catch (_) {
    return { x: 0, y: 0, width: 1920, height: 1080 };
  }
}

/** Fit a 9:16 content rectangle, accounting for the native frame, in workArea. */
function fitPortraitSize(window, screen, requested) {
  const work = getDisplayWorkArea(window, screen);
  const bounds = window?.getBounds?.() || { width: 1500, height: 800 };
  const content = window?.getContentBounds?.() || bounds;
  const frameWidth = Math.max(0, Math.round((bounds.width || work.width) - (content.width || bounds.width)));
  const frameHeight = Math.max(0, Math.round((bounds.height || work.height) - (content.height || bounds.height)));
  const availableWidth = Math.max(1, Math.floor(work.width - frameWidth));
  const availableHeight = Math.max(1, Math.floor(work.height - frameHeight));
  const stored = positiveSize(requested);
  const scale = Math.max(1, Math.floor(Math.min(
    availableWidth / 9, availableHeight / 16,
    stored ? stored.width / 9 : Infinity, stored ? stored.height / 16 : Infinity
  )));
  return { width: 9 * scale, height: 16 * scale };
}

function setAspectRatio(window, ratio) {
  if (ratio === null) {
    if (typeof window?.setAspectRatio === 'function') window.setAspectRatio(0);
    return;
  }
  if (typeof window?.setAspectRatio === 'function') window.setAspectRatio(ratio);
}

function getAspectRatio(window) {
  try {
    const value = window?.getAspectRatio?.();
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch (_) {
    return null;
  }
}

function fitDesktopBounds(window, bounds, screen) {
  const size = positiveSize(bounds);
  if (!size) return null;
  const work = getDisplayWorkArea(window, screen);
  const width = clamp(size.width, 1, work.width);
  const height = clamp(size.height, 1, work.height);
  return {
    x: clamp(Number.isInteger(bounds.x) ? bounds.x : work.x, work.x, work.x + Math.max(0, work.width - width)),
    y: clamp(Number.isInteger(bounds.y) ? bounds.y : work.y, work.y, work.y + Math.max(0, work.height - height)),
    width,
    height
  };
}

function applyContentSize(window, size) {
  if (typeof window?.setContentSize === 'function') window.setContentSize(size.width, size.height);
  else window?.setBounds?.(size);
}

function applyPortraitGeometry(window, screen, requested) {
  const size = fitPortraitSize(window, screen, requested);
  if (typeof window?.setMinimumSize === 'function') {
    window.setMinimumSize(Math.min(PORTRAIT_MIN.width, size.width), Math.min(PORTRAIT_MIN.height, size.height));
  }
  applyContentSize(window, size);
  setAspectRatio(window, PORTRAIT_RATIO);
  window.setMaximizable?.(false);
  window.setFullScreenable?.(false);
  const bounds = window.getBounds?.();
  const work = getDisplayWorkArea(window, screen);
  if (bounds && window.setPosition) {
    window.setPosition(clamp(bounds.x, work.x, work.x + Math.max(0, work.width - bounds.width)),
      clamp(bounds.y, work.y, work.y + Math.max(0, work.height - bounds.height)));
  }
  return size;
}

function cleanText(value, limit) {
  if (typeof value !== 'string') return null;
  // Drop control characters and bidi overrides; preserve line breaks and tabs.
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, limit);
}

const LIVE_FEATURES = new Set(['overview', 'explain', 'transcript', 'sentence', 'review', 'stats', 'plan', 'summary']);
const LIVE_SENTENCE_LOOP_MODES = new Set(['off', 'ab', 'sentence']);

function publicShowcase(value) {
  if (!isPlainObject(value) || !LIVE_FEATURES.has(value.feature)) return null;
  const number = (input, max = 1e9) => Number.isFinite(input) ? clamp(input, 0, max) : 0;
  const record = (input, keys) => isPlainObject(input)
    ? Object.fromEntries(keys.map(key => [key, number(input[key])])) : null;
  return {
    feature: value.feature,
    transcript: Array.isArray(value.transcript) ? value.transcript.slice(0, 6).filter(isPlainObject).map(cue => ({
      time: number(cue.time), text: cleanText(cue.text, 500) || '', current: cue.current === true
    })) : [],
    sentence: isPlainObject(value.sentence) ? {
      text: cleanText(value.sentence.text, 1000) || '', start: number(value.sentence.start), end: number(value.sentence.end), saved: value.sentence.saved === true,
      ...(LIVE_SENTENCE_LOOP_MODES.has(value.sentence.loopMode) ? { loopMode: value.sentence.loopMode } : {}),
      ...(Number.isFinite(value.sentence.loopCount) ? { loopCount: number(value.sentence.loopCount, 10000) } : {}),
      ...(Number.isFinite(value.sentence.loopsDone) ? { loopsDone: number(value.sentence.loopsDone, 10000) } : {}),
      ...(typeof value.sentence.autoPause === 'boolean' ? { autoPause: value.sentence.autoPause } : {})
    } : null,
    review: record(value.review, ['total', 'due', 'mastered', 'today', 'streak']),
    plan: isPlainObject(value.plan) ? {
      days: number(value.plan.days, 3650), progress: number(value.plan.progress, 100), goal: cleanText(value.plan.goal, 500) || '',
      ...(Array.isArray(value.plan.completedDates) ? {
        completedDates: [...new Set(value.plan.completedDates
          .filter(date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)))]
          .slice(-366)
      } : {}),
      ...(typeof value.plan.todayChecked === 'boolean' ? { todayChecked: value.plan.todayChecked } : {}),
      ...(Array.isArray(value.plan.dailyFocus) ? {
        dailyFocus: value.plan.dailyFocus.slice(0, 60).map(text => cleanText(text, 500)).filter(Boolean)
      } : {}),
      ...(Array.isArray(value.plan.recommendations) ? {
        recommendations: value.plan.recommendations.slice(0, 20).map(text => cleanText(text, 1000)).filter(Boolean)
      } : {}),
      ...(Number.isFinite(value.plan.dueCount) ? { dueCount: number(value.plan.dueCount, 1e9) } : {})
    } : null,
    records: Array.isArray(value.records) ? value.records.slice(0, 8).map(text => cleanText(text, 100)).filter(Boolean) : [],
    ...(value.reviewCard !== undefined ? { reviewCard: isPlainObject(value.reviewCard) ? {
      question: cleanText(value.reviewCard.question, 1000) || '', answer: value.reviewCard.revealed === true ? cleanText(value.reviewCard.answer, 4000) || '' : '', revealed: value.reviewCard.revealed === true,
      ...(Array.isArray(value.reviewCard.ratingLabels) ? {
        ratingLabels: value.reviewCard.ratingLabels.slice(0, 4).map(text => cleanText(text, 60)).filter(Boolean)
      } : {}),
      ...(typeof value.reviewCard.nextReview === 'string' || value.reviewCard.nextReview === null
        ? { nextReview: value.reviewCard.nextReview === null ? null : cleanText(value.reviewCard.nextReview, 100) } : {}),
      ...(Number.isFinite(value.reviewCard.interval) ? { interval: number(value.reviewCard.interval, 1e6) } : {}),
      ...(Number.isFinite(value.reviewCard.repetitions) ? { repetitions: number(value.reviewCard.repetitions, 1e6) } : {})
    } : null } : {}),
    ...(value.story !== undefined ? { story: isPlainObject(value.story) ? {
      title: value.story.blind === true ? '' : cleanText(value.story.title, 300) || '', english: value.story.blind === true ? '' : cleanText(value.story.english, 4000) || '', translation: value.story.blind === true ? '' : cleanText(value.story.translation, 4000) || '', blind: value.story.blind === true
    } : null } : {})
  };
}

function applyPublicSettings(snapshot, settings) {
  if (settings.privacy || snapshot.hidden) {
    Object.assign(snapshot, { mediaUrl: null, playing: false, english: '', translation: '', selectedText: '', explanation: '', explaining: false, todaySeconds: 0, totalSeconds: 0, todayLearned: null });
    if (snapshot.showcase) snapshot.showcase = publicShowcase({ feature: snapshot.showcase.feature });
  } else if (!settings.showStats) {
    Object.assign(snapshot, { todaySeconds: 0, totalSeconds: 0, todayLearned: null });
    if (snapshot.showcase) snapshot.showcase = { ...snapshot.showcase, review: null, plan: null, records: [], reviewCard: null, story: null };
  }
  if (!settings.showTranslation) {
    snapshot.translation = '';
    if (snapshot.showcase?.story) snapshot.showcase = { ...snapshot.showcase, story: { ...snapshot.showcase.story, translation: '' } };
  }
}

function validMediaUrl(value, port) {
  if (value === null) return true;
  if (typeof value !== 'string' || !value || value.length > MAX_MEDIA_URL_LENGTH) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:')
      && LOOPBACK_HOSTS.has(url.hostname)
      && Number(url.port) === Number(port)
      && !url.username && !url.password && !url.hash
      && url.pathname === '/video'
      && url.searchParams.getAll('token').length === 1
      && /^[A-Za-z0-9_-]{1,256}$/.test(url.searchParams.get('token') || '')
      && [...url.searchParams.keys()].every(key => key === 'token');
  } catch (_) {
    return false;
  }
}

/** Build a fresh allowlisted payload. Invalid snapshots are rejected as a whole. */
function sanitizeLiveSnapshot(snapshot, getVideoServerPort) {
  if (!isPlainObject(snapshot)) return null;
  const settingsPatch = sanitizeSettings(snapshot.settings);
  if (!settingsPatch) return null;
  const settings = { ...DEFAULT_LIVE_SETTINGS, ...settingsPatch };
  if (!validMediaUrl(snapshot.mediaUrl, getVideoServerPort())) return null;
  const result = { mediaUrl: snapshot.mediaUrl, settings };
  if (snapshot.showcase !== undefined) {
    const showcase = publicShowcase(snapshot.showcase);
    if (!showcase) return null;
    result.showcase = showcase;
  }
  for (const [key, limit] of Object.entries(TEXT_LIMITS)) {
    const text = cleanText(snapshot[key], limit);
    if (text === null) return null;
    result[key] = text;
  }
  for (const [key, max] of Object.entries(NUMBER_LIMITS)) {
    if (key === 'todayLearned' && snapshot[key] === null) {
      result[key] = null;
      continue;
    }
    const number = snapshot[key];
    if (typeof number !== 'number' || !Number.isFinite(number) || number < 0 || number > max) return null;
    result[key] = number;
  }
  if (snapshot.todayLearned !== null && (!Number.isInteger(result.todayLearned))) return null;
  if (snapshot.seekRevision !== undefined) {
    if (!Number.isSafeInteger(snapshot.seekRevision) || snapshot.seekRevision < 0) return null;
    result.seekRevision = snapshot.seekRevision;
  }
  for (const key of ['playing', 'explaining', 'hidden']) {
    if (typeof snapshot[key] !== 'boolean') return null;
    result[key] = snapshot[key];
  }
  return result;
}

function createLiveManager({
  BrowserWindow,
  ipcMain,
  screen,
  store,
  isTrustedIpc,
  getMainWindow,
  getStartUrl,
  getVideoServerPort,
  onStateChange,
  browserServer,
  snapshotIntervalMs = SNAPSHOT_INTERVAL_MS
}) {
  let hostWindow = null;
  let outputWindow = null;
  let outputReady = false;
  let latestSnapshot = null;
  let snapshotTimer = null;
  const storedMode = store.get('liveMode');
  let mode = isMode(storedMode) ? storedMode : 'desktop';
  const storedSettings = sanitizeSettings(store.get('liveSettings')) || {};
  const settings = { ...DEFAULT_LIVE_SETTINGS, ...storedSettings };
  // Migrate older profiles that only stored the reserveCamera boolean.
  if (storedSettings.cameraLayout === undefined && storedSettings.reserveCamera === true) {
    settings.cameraLayout = 'reserve';
  }
  let desktopGeometry = null;
  let returnWindowState = { maximized: false, fullscreen: false };
  let queue = Promise.resolve();
  let closed = false;
  let lastEmittedState = '';
  let publishListener;
  let readyListener;

  const getState = () => ({
    mode,
    settings: { ...settings },
    outputOpen: isOutputOpen(),
    ...(browserServer ? {
      browserOutputOpen: Boolean(browserServer.getUrl()),
      browserOutputUrl: browserServer.getUrl() || null
    } : {})
  });
  const isOutputOpen = () => Boolean(outputWindow && !outputWindow.isDestroyed());
  const emitState = () => {
    onStateChange?.(getState());
    const window = getMainWindow?.();
    if (!window || window.isDestroyed()) return;
    const state = getState();
    // A background controller must still publish current playback during capture.
    window.webContents.setBackgroundThrottling?.(!(state.outputOpen || state.browserOutputOpen));
    const serialized = JSON.stringify(state);
    if (serialized === lastEmittedState) return;
    lastEmittedState = serialized;
    try {
      window.webContents.send('liveStateChanged', state);
    } catch (_) {}
  };
  const result = (error) => ({ success: !error, state: getState(), ...(error ? { error } : {}) });
  const persist = (key, value) => {
    try { store.set(key, value); } catch (_) { /* Geometry still works without persistence. */ }
  };
  const persistCommon = () => {
    persist('liveMode', mode);
    persist('liveSettings', { ...settings });
  };
  const desktopSnapshot = () => {
    const window = getMainWindow?.();
    if (!window || window.isDestroyed()) return;
    const bounds = window.getNormalBounds?.() || window.getBounds?.();
    const size = positiveSize(bounds);
    if (size) desktopGeometry = { bounds: fitDesktopBounds(window, bounds, screen), aspectRatio: getAspectRatio(window) };
  };
  const persistDesktop = () => {
    if (!desktopGeometry) return;
    persist('liveDesktopBounds', { ...desktopGeometry.bounds });
    persist('liveDesktopMinSize', { ...DESKTOP_MIN });
  };
  const restoreDesktopGeometry = () => {
    const window = getMainWindow?.();
    if (!window || window.isDestroyed()) return;
    const minimum = positiveSize(store.get('liveDesktopMinSize')) || DESKTOP_MIN;
    window.setMaximizable?.(true);
    window.setFullScreenable?.(true);
    if (typeof window.setMinimumSize === 'function') window.setMinimumSize(minimum.width, minimum.height);
    setAspectRatio(window, desktopGeometry?.aspectRatio ?? null);
    const bounds = fitDesktopBounds(window, store.get('liveDesktopBounds'), screen);
    if (bounds) {
      if (typeof window.setBounds === 'function') window.setBounds(bounds);
      else window.setContentSize(bounds.width, bounds.height);
    }
  };
  const applyInitialGeometry = () => {
    if (!positiveSize(store.get('liveDesktopBounds'))) {
      desktopSnapshot();
      persistDesktop();
    }
    if (mode === 'portrait') applyPortraitGeometry(hostWindow, screen, store.get('livePortraitSize'));
    else restoreDesktopGeometry();
  };

  const sendLatest = () => {
    if (!isOutputOpen() || !outputReady) return;
    try {
      outputWindow.webContents.send('liveOutput:snapshot', latestSnapshot);
    } catch (_) {}
  };
  const clearSnapshotTimer = () => {
    if (snapshotTimer) clearTimeout(snapshotTimer);
    snapshotTimer = null;
  };
  const publishSnapshot = (snapshot) => {
    const sanitized = sanitizeLiveSnapshot(snapshot, getVideoServerPort);
    if (!sanitized) return;
    const wasHidden = latestSnapshot?.hidden;
    latestSnapshot = { ...sanitized, settings: { ...settings } };
    applyPublicSettings(latestSnapshot, settings);
    if (browserServer?.getUrl()) browserServer.update(latestSnapshot);
    if (!isOutputOpen() || !outputReady) return;
    if (latestSnapshot.hidden && !wasHidden) {
      clearSnapshotTimer();
      sendLatest();
      return;
    }
    if (!snapshotTimer) {
      snapshotTimer = setTimeout(() => {
        snapshotTimer = null;
        sendLatest();
      }, snapshotIntervalMs);
      // Do not keep the process alive solely for a pending output update.
      if (snapshotTimer.unref) snapshotTimer.unref();
    }
  };

  const closeOutput = () => {
    clearSnapshotTimer();
    outputReady = false;
    if (!browserServer?.getUrl()) latestSnapshot = null;
    const window = outputWindow;
    outputWindow = null;
    if (window && !window.isDestroyed()) {
      try { window.close(); } catch (_) {}
    }
    emitState();
  };
  const openOutput = () => {
    if (closed || isOutputOpen()) return;
    try {
      const size = fitPortraitSize(null, screen, store.get('liveOutputSize'));
      outputReady = false;
      const window = new BrowserWindow({
        width: size.width,
        height: size.height,
        minWidth: Math.min(PORTRAIT_MIN.width, size.width),
        minHeight: Math.min(PORTRAIT_MIN.height, size.height),
        title: 'LEP · 直播输出',
        frame: false,
        show: true,
        resizable: true,
        maximizable: false,
        fullscreenable: false,
        useContentSize: true,
        modal: false,
        webPreferences: {
          sandbox: true,
          backgroundThrottling: false,
          partition: 'lep-live-output',
          nodeIntegration: false,
          contextIsolation: true,
          enableRemoteModule: false,
          webviewTag: false,
          webSecurity: true,
          preload: require('path').join(__dirname, 'liveOutputPreload.js')
        }
      });
      outputWindow = window;
      window.setMenu(null);
      applyPortraitGeometry(window, screen, size);
      window.webContents.session?.setPermissionRequestHandler?.((_contents, _permission, callback) => callback(false));
      window.webContents.session?.setPermissionCheckHandler?.(() => false);
      const startUrl = getStartUrl();
      outputWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      outputWindow.webContents.on('will-navigate', (event, url) => {
        try {
          const destination = new URL(url);
          const trusted = new URL(startUrl);
          if (destination.protocol !== trusted.protocol || destination.host !== trusted.host || destination.pathname !== trusted.pathname) event.preventDefault();
        } catch (_) { event.preventDefault(); }
      });
      outputWindow.webContents.on('will-redirect', (event, url) => {
        try {
          const destination = new URL(url);
          const trusted = new URL(startUrl);
          if (destination.protocol !== trusted.protocol || destination.host !== trusted.host || destination.pathname !== trusted.pathname) event.preventDefault();
        } catch (_) { event.preventDefault(); }
      });
      outputWindow.webContents.on('did-fail-load', (_event, _code, _description, isMainFrame) => {
        if (isMainFrame !== false && outputWindow === window && isOutputOpen()) closeOutput();
      });
      outputWindow.on('close', () => {
        const content = positiveSize(window.getContentBounds());
        if (content) persist('liveOutputSize', content);
      });
      outputWindow.on('closed', () => {
        if (outputWindow === window) {
          outputWindow = null;
          outputReady = false;
          if (!browserServer?.getUrl()) latestSnapshot = null;
          clearSnapshotTimer();
          emitState();
        }
      });
      outputWindow.loadURL(startUrl).catch(() => {
        if (outputWindow === window && isOutputOpen()) closeOutput();
      });
      emitState();
    } catch (error) {
      const failed = outputWindow;
      outputWindow = null;
      outputReady = false;
      try { if (failed && !failed.isDestroyed()) failed.close(); } catch (_) {}
      emitState();
      console.warn('直播输出窗口打开失败:', error.message);
    }
  };
  const setOutputOpen = (open) => {
    if (open) openOutput();
    else closeOutput();
    return result(open && !isOutputOpen() ? '无法打开直播输出窗口' : undefined);
  };
  const setBrowserOutputOpen = async (open) => {
    try {
      if (!browserServer || closed) return result('浏览器直播源不可用');
      if (open) {
        await browserServer.start();
        if (closed) { browserServer.stop(); return result('主窗口已关闭'); }
        browserServer.update(latestSnapshot);
      } else browserServer.stop();
      emitState();
      return result();
    } catch (error) {
      emitState();
      return result('无法启动 OBS 浏览器源：' + error.message);
    }
  };
  const rememberGeometry = () => {
    if (!hostWindow || hostWindow.isDestroyed()) return;
    if (mode === 'desktop') {
      desktopSnapshot();
      persistDesktop();
    } else {
      const content = positiveSize(hostWindow.getContentBounds?.());
      if (content) persist('livePortraitSize', content);
    }
  };
  const setMode = (nextMode) => {
    if (!isMode(nextMode)) return Promise.resolve(result('无效的直播模式'));
    const operation = queue.then(async () => {
      if (closed || !hostWindow || hostWindow.isDestroyed()) return result('主窗口不可用');
      if (nextMode === mode) return result();
      const window = hostWindow;
      const previous = mode;
      try {
        if (nextMode === 'portrait') {
          // Capture normal desktop geometry before changing maximized/fullscreen.
          desktopSnapshot();
          persistDesktop();
          returnWindowState = {
            maximized: typeof window.isMaximized === 'function' && window.isMaximized(),
            fullscreen: typeof window.isFullScreen === 'function' && window.isFullScreen()
          };
          if (returnWindowState.maximized && typeof window.unmaximize === 'function') window.unmaximize();
          if (returnWindowState.fullscreen && typeof window.setFullScreen === 'function') {
            window.setFullScreen(false);
            // Native macOS full screen leaves asynchronously.
            if (window.isFullScreen()) {
              await new Promise(resolve => {
                const finish = () => {
                  clearTimeout(timer);
                  window.removeListener('leave-full-screen', finish);
                  resolve();
                };
                const timer = setTimeout(finish, 2000);
                window.once('leave-full-screen', finish);
              });
              if (window.isDestroyed() || window.isFullScreen()) return result('请等待全屏退出后重试');
            }
          }
          mode = nextMode;
          const size = applyPortraitGeometry(window, screen, store.get('livePortraitSize'));
          persist('livePortraitSize', size);
        } else {
          rememberGeometry();
          mode = nextMode;
          restoreDesktopGeometry();
          if (returnWindowState.maximized && typeof window.maximize === 'function') window.maximize();
          if (returnWindowState.fullscreen && typeof window.setFullScreen === 'function') window.setFullScreen(true);
        }
        persistCommon();
        emitState();
        return result();
      } catch (_) {
        mode = previous;
        try {
          if (mode === 'desktop') restoreDesktopGeometry();
          else applyPortraitGeometry(window, screen);
        } catch (_) {}
        return result('窗口模式切换失败');
      }
    });
    queue = operation.catch(() => {});
    return operation;
  };

  const register = (window) => {
    if (closed) return;
    hostWindow = window;
    applyInitialGeometry();
    window.on?.('close', rememberGeometry);
    window.on?.('closed', dispose);
    const reject = () => result('不受信任的 IPC 来源');
    ipcMain.handle('getLiveState', event => isTrustedIpc(event, getMainWindow?.()) ? result() : reject());
    ipcMain.handle('setLiveMode', (event, value) => isTrustedIpc(event, getMainWindow?.())
      ? setMode(value) : Promise.resolve(reject()));
    ipcMain.handle('setLiveSettings', (event, value) => {
      if (!isTrustedIpc(event, getMainWindow?.())) return reject();
      const patch = sanitizeSettings(value);
      if (!patch) return result('无效的直播设置');
      return setSettings(patch);
    });
    ipcMain.handle('setLiveOutputOpen', (event, value) => {
      if (!isTrustedIpc(event, getMainWindow?.()) || typeof value !== 'boolean') return reject();
      return setOutputOpen(value);
    });
    ipcMain.handle('setLiveBrowserOutputOpen', (event, value) => {
      if (!isTrustedIpc(event, getMainWindow?.()) || typeof value !== 'boolean') return reject();
      return setBrowserOutputOpen(value);
    });
    publishListener = (event, snapshot) => {
      if (isTrustedIpc(event, getMainWindow?.())) publishSnapshot(snapshot);
    };
    ipcMain.on('publishLiveSnapshot', publishListener);
    readyListener = event => {
      // The host is NOT a valid ready sender, even if it knows this channel.
      if (!isOutputOpen() || event?.sender !== outputWindow?.webContents) return;
      const sender = event.sender;
      const frame = event.senderFrame;
      if (sender.isDestroyed?.()) return;
      if (frame && sender.mainFrame && frame !== sender.mainFrame
        && (!frame.routingId || frame.routingId !== sender.mainFrame.routingId)) return;
      if (frame?.url) {
        try {
          const actual = new URL(frame.url);
          const trusted = new URL(getStartUrl());
          if (actual.host !== trusted.host || actual.pathname !== trusted.pathname || actual.protocol !== trusted.protocol) return;
        } catch (_) { return; }
      }
      outputReady = true;
      sendLatest();
    };
    ipcMain.on('liveOutput:ready', readyListener);
  };

  const setSettings = (patch) => {
    const valid = sanitizeSettings(patch);
    if (!valid) return result('无效的直播设置');
    const normalized = { ...valid };
    if (valid.cameraLayout !== undefined) {
      delete normalized.reserveCamera;
      settings.reserveCamera = valid.cameraLayout !== 'off';
    } else if (valid.reserveCamera !== undefined) {
      settings.cameraLayout = valid.reserveCamera ? 'reserve' : 'off';
    }
    Object.assign(settings, normalized);
    persistCommon();
    if (latestSnapshot) {
      latestSnapshot = { ...latestSnapshot, settings: { ...settings } };
      applyPublicSettings(latestSnapshot, settings);
      if (browserServer?.getUrl()) browserServer.update(latestSnapshot);
      clearSnapshotTimer();
      sendLatest();
    }
    emitState();
    return result();
  };

  const dispose = () => {
    if (closed) return;
    closed = true;
    browserServer?.stop();
    clearSnapshotTimer();
    try { rememberGeometry(); } catch (_) {}
    hostWindow?.removeListener?.('close', rememberGeometry);
    hostWindow?.removeListener?.('closed', dispose);
    if (isOutputOpen()) {
      const output = outputWindow;
      outputWindow = null;
      outputReady = false;
      latestSnapshot = null;
      try { output.close(); } catch (_) {}
    }
    // ipcMain handlers belong to the single app lifetime; removing them here
    // avoids stale window references if this manager is disposed in a test.
    ipcMain.removeHandler?.('getLiveState');
    ipcMain.removeHandler?.('setLiveMode');
    ipcMain.removeHandler?.('setLiveSettings');
    ipcMain.removeHandler?.('setLiveOutputOpen');
    ipcMain.removeHandler?.('setLiveBrowserOutputOpen');
    if (publishListener) ipcMain.removeListener?.('publishLiveSnapshot', publishListener);
    if (readyListener) ipcMain.removeListener?.('liveOutput:ready', readyListener);
  };

  return {
    register,
    getState,
    setMode,
    setSettings,
    setOutputOpen,
    setBrowserOutputOpen,
    getBrowserOutputUrl: () => browserServer?.getUrl(),
    publishSnapshot,
    closeOutput,
    dispose,
    sanitizeLiveSnapshot
  };
}

module.exports = {
  createLiveManager,
  sanitizeLiveSnapshot,
  sanitizeSettings,
  fitPortraitSize,
  fitDesktopBounds,
  applyPortraitGeometry,
  DEFAULT_LIVE_SETTINGS,
  PORTRAIT_RATIO,
  PORTRAIT_MIN,
  DESKTOP_MIN
};
