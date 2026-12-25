const { app, BrowserWindow, ipcMain, dialog, Menu, protocol, shell, nativeImage, screen, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

// 统一 userData 路径：dev 模式下 app.getName() = 'lep'（package.json name），
// 打包后也可能是 'lep'。用 setPath 强制固定为 'LEP'。
// 必须在创建 electron-store 以及 require 任何会读取 userData 的本地模块之前执行，
// 否则配置会被写到 .../lep 而数据库写到 .../LEP（两者分裂，API Key 读不到）。
app.setName('LEP');
const _userDataBase = path.join(app.getPath('appData'), 'LEP');
app.setPath('userData', _userDataBase);

const Database = require('better-sqlite3');
// main.js ships at the asar root while the main-process modules live in main/,
// so this must stay './main/database' (a './database' require fails in the
// packaged app — see main/requireGraph.test.js).
const { initializeDatabase } = require('./main/database');
const Store = require('electron-store'); // 引入electron-store用于保存配置
const { autoUpdater } = require('electron-updater');
const log = require('electron-log');
const { registerIpcHandlers } = require('./main/ipc');
const { startVideoServer, getVideoServerPort } = require('./main/services/videoServer');
const { isTrustedAppUrl, isTrustedIpc } = require('./main/services/ipcSecurity');
const { buildMenuTemplate, syncMenuState } = require('./main/appMenu');
const { createLiveManager } = require('./main/liveWindow');
const { createLiveBrowserServer } = require('./main/services/liveBrowserServer');

// 注册为安全协议，支持流媒体加载
protocol.registerSchemesAsPrivileged([{ scheme: 'lep', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, bypassCSP: true } }]);

// 创建配置存储实例（此时 userData 已固定为 .../LEP）
const store = new Store();
console.log('配置存储路径:', store.path);

const state = {
  mainWindow: null,
  db: null,
  liveManager: null
};

registerIpcHandlers({
  app,
  ipcMain,
  dialog,
  BrowserWindow,
  store,
  state,
  autoUpdater
});

// 数据存储目录（放在用户目录，避免在 asar 内创建）
const appDataPath = app.getPath('userData'); // 现在固定是 .../LEP
const DATA_PATH = path.join(appDataPath, 'data');
const DB_PATH = path.join(DATA_PATH, 'userdata.db');

let mainWindow;
let db;

console.log('应用路径信息:', {
  __dirname,
  appDataPath,
  DATA_PATH,
  DB_PATH,
  lastVideoDir: store.get('lastVideoDir') || app.getPath('videos')
});

// 历史兼容：以前 setName 在 getPath 之后，dev 模式下会落到 'lep' 目录；
// 现在统一到 'LEP'。如果新目录不存在但旧目录有数据，搬过去而不是新建空 DB。
try {
  const legacyDir = path.join(path.dirname(appDataPath), 'lep');
  const legacyDb = path.join(legacyDir, 'data', 'userdata.db');
  if (!fs.existsSync(DB_PATH) && fs.existsSync(legacyDb) && legacyDir !== appDataPath) {
    fs.mkdirSync(DATA_PATH, { recursive: true });
    fs.copyFileSync(legacyDb, DB_PATH);
    // 一并搬 stories 音频目录（如有）
    const legacyStories = path.join(legacyDir, 'stories');
    const newStories = path.join(appDataPath, 'stories');
    if (fs.existsSync(legacyStories) && !fs.existsSync(newStories)) {
      try { fs.cpSync(legacyStories, newStories, { recursive: true }); } catch (_) {}
    }
    console.log('[migrate] 已从旧目录拷贝 DB:', legacyDb, '->', DB_PATH);
  }
} catch (e) {
  console.warn('[migrate] 旧 userData 迁移失败（可忽略）:', e.message);
}

// 确保数据目录存在
try {
  if (!fs.existsSync(DATA_PATH)) {
    fs.mkdirSync(DATA_PATH, { recursive: true });
    console.log('创建数据目录:', DATA_PATH);
  }
} catch (error) {
  console.error('创建数据目录失败:', error);
}

// 配置日志
log.transports.file.level = 'info';
autoUpdater.logger = log;

// 配置自动更新
autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = true;

// ===== 新增：本地HTTP服务器用于视频范围请求 =====
startVideoServer();

// 添加新的 app 协议
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }]);


// 应用启动时创建窗口
app.whenReady().then(async () => {
  if (process.platform === 'darwin' && app.dock) {
    const dockIconPath = app.isPackaged
      ? path.join(process.resourcesPath, 'assets', 'lep-icon-1024.png')
      : path.join(__dirname, 'assets', 'lep-icon-1024.png');
    const dockIcon = nativeImage.createFromPath(dockIconPath);
    if (!dockIcon.isEmpty()) app.dock.setIcon(dockIcon);
  }

  // 确保数据目录存在
  if (!fs.existsSync(DATA_PATH)) {
    fs.mkdirSync(DATA_PATH, { recursive: true });
    console.log('创建数据目录');
  }
  
  // 初始化数据库连接，添加错误处理
  let databaseInitError = null;
  try {
    db = new Database(DB_PATH);
    state.db = db;
    const { schemaVersion } = initializeDatabase(db);
    console.log('数据库就绪:', DB_PATH, 'schemaVersion=', schemaVersion);
  } catch (error) {
    console.error('数据库初始化失败:', error);
    // initializeDatabase 是事务性的，但已打开的 SQLite 句柄仍需关闭，
    // 否则 Windows 上文件会被占用，后续重试也无法重新打开。
    if (db) {
      try {
        db.close();
        console.log('数据库连接已关闭');
      } catch (closeError) {
        console.warn('关闭数据库连接失败:', closeError);
      }
    }
    db = null;
    state.db = null;
    databaseInitError = { error: error.message, dbPath: DB_PATH };
    log.error('数据库初始化失败:', error);
  }
  let iconPath;

  if (process.platform === 'win32') {
    iconPath = path.join(__dirname, 'assets', 'icon.ico');
  } else if (process.platform === 'linux') {
    iconPath = path.join(__dirname, 'assets', 'icon.png');
  } else {
    // macOS 通常不需要在 BrowserWindow 中设置图标（使用 .icns + Info.plist）
    iconPath = undefined;
  }
  
  // Create the main window
  mainWindow = new BrowserWindow({
    width: 1500,
    height: 800,
    minWidth: 1200,
    minHeight: 600,
    title: 'LEP',
    icon: iconPath, // 你的图标路径
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      enableRemoteModule: false,
      preload: path.join(__dirname, 'preload.js'),
      webviewTag: true,
      webSecurity: true, // 启用 webSecurity
    }
  });
  state.mainWindow = mainWindow;
  
  // 检查命令行参数获取开发服务器 URL
  const devServerUrlArg = process.argv.find(arg => arg.startsWith('--devServerUrl='));
  const devServerUrl = !app.isPackaged && devServerUrlArg
    ? devServerUrlArg.slice('--devServerUrl='.length)
    : null;
  const packagedUrl = pathToFileURL(path.join(__dirname, 'build', 'index.html')).toString();
  const startUrl = devServerUrl && isTrustedAppUrl(devServerUrl) ? devServerUrl : packagedUrl;

  console.log('最终加载URL:', startUrl); // 保留此关键日志

  let lastMenuState = {};
  let syncLiveMenu = () => {};
  const liveManager = createLiveManager({
    BrowserWindow,
    ipcMain,
    screen,
    store,
    isTrustedIpc,
    getMainWindow: () => state.mainWindow,
    getStartUrl: () => startUrl,
    getVideoServerPort,
    browserServer: createLiveBrowserServer({ buildDir: path.join(__dirname, 'build'), getVideoServerPort, store }),
    onStateChange: () => syncLiveMenu()
  });
  state.liveManager = liveManager;
  liveManager.register(mainWindow);
  syncLiveMenu = () => syncMenuState(Menu.getApplicationMenu(), {
    ...lastMenuState,
    liveMode: liveManager.getState().mode,
    outputOpen: liveManager.getState().outputOpen,
    browserOutputOpen: liveManager.getState().browserOutputOpen,
    livePrivacy: liveManager.getState().settings.privacy
  });

  mainWindow.loadURL(startUrl)
    .then(() => {
      console.log(`成功加载URL: ${startUrl}`); // 保留
      if (devServerUrl) {
        mainWindow.webContents.executeJavaScript('document.title')
          .then(title => console.log('开发服务器页面标题:', title))
          .catch(e => console.error('无法获取开发服务器页面标题:', e));
      }
      // 设置 CSP 头
      mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
        // 跳过自定义 lep 协议的 CSP 限制，直接返回原始头
        if (details.url.startsWith('lep://')) {
          return callback({ responseHeaders: details.responseHeaders });
        }
        // 对其他请求，添加 CSP，允许 lep: 和 media-src
        const csp = "default-src 'self' lep:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; media-src 'self' lep: data: blob: http://127.0.0.1:* http://localhost:*; frame-src https: http:; child-src https: http:;";
        callback({
          responseHeaders: {
            ...details.responseHeaders,
            'Content-Security-Policy': [csp]
          }
        });
      });
    })
    .catch(err => {
      console.error(`加载URL失败: ${startUrl}`, err); // 保留
    });

  mainWindow.webContents.on('did-finish-load', () => {
    console.log('页面加载完成 (did-finish-load)');
    if (mainWindow && !mainWindow.isDestroyed()) {
      // 启动阶段初始化失败时 mainWindow 还未创建，等页面加载完成再上报。
      if (databaseInitError) {
        mainWindow.webContents.send('databaseInitError', databaseInitError);
      }
      // 自动打开 DevTools 与注入 CSS 逻辑已移除
    } else {
       console.warn('尝试在 did-finish-load 中操作，但 mainWindow 已不存在');
    }
  });
  
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
    console.error('页面加载失败:', errorCode, errorDescription);
  });
  
  mainWindow.on('closed', () => {
    console.log('窗口已关闭');
    liveManager.dispose();
    mainWindow = null;
    state.mainWindow = null;
    syncMenuState(Menu.getApplicationMenu());
  });


  const sendMenuCommand = command => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('menuCommand', command);
    }
  };
  const openSettings = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('openApiKeySettings');
    }
  };
  const showMessage = options => mainWindow && !mainWindow.isDestroyed()
    ? dialog.showMessageBox(mainWindow, options)
    : dialog.showMessageBox(options);
  const releasePage = 'https://github.com/MLcore-Engine/learn-player/releases/latest';
  const openLink = async url => {
    try { await shell.openExternal(url); }
    catch (error) {
      log.warn('打开链接失败:', error.message);
      await showMessage({ type: 'warning', title: '打开链接失败', message: '无法打开网页，请检查系统浏览器设置。', buttons: ['确定'] });
    }
  };
  let checkingUpdate = false;
  const checkUpdate = async () => {
    if (checkingUpdate) return;
    checkingUpdate = true;
    try {
      const result = await autoUpdater.checkForUpdates();
      if (result?.isUpdateAvailable) {
        const choice = await showMessage({
          type: 'info', title: '检查更新', message: `发现新版本 ${result.updateInfo.version}`,
          detail: `当前版本 ${app.getVersion()}`, buttons: ['前往下载', '稍后'], cancelId: 1
        });
        if (choice.response === 0) await openLink(releasePage);
      } else if (result) {
        await showMessage({ type: 'info', title: '检查更新', message: '暂无可用更新', detail: `当前版本 ${app.getVersion()}`, buttons: ['确定'] });
      } else {
        const choice = await showMessage({ type: 'info', title: '检查更新', message: '当前运行环境不支持在线更新检查', buttons: ['查看发布版本', '关闭'], cancelId: 1 });
        if (choice.response === 0) await openLink(releasePage);
      }
    } catch (error) {
      log.warn('手动检查更新失败:', error.message);
      const choice = await showMessage({ type: 'warning', title: '检查更新', message: '暂时无法检查更新，请检查网络连接。', buttons: ['查看发布版本', '关闭'], cancelId: 1 });
      if (choice.response === 0) await openLink(releasePage);
    } finally {
      checkingUpdate = false;
    }
  };
  const menu = Menu.buildFromTemplate(buildMenuTemplate({
    platform: process.platform,
    appName: app.name,
    onCommand: sendMenuCommand,
    onSettings: openSettings,
    onAbout: () => void showMessage({
      type: 'info', title: '关于 LEP', message: 'LEP · 英语学习播放器',
      detail: `版本 ${app.getVersion()}\n视频精听、词句解释与复习学习`, buttons: ['关闭']
    }),
    onUpdate: () => void checkUpdate(),
    onHelp: () => void openLink('https://github.com/MLcore-Engine/learn-player#readme'),
    onFeedback: () => void openLink('https://github.com/MLcore-Engine/learn-player/issues'),
    onToggleLiveMode: () => {
      const current = liveManager.getState().mode;
      void liveManager.setMode(current === 'portrait' ? 'desktop' : 'portrait').then(syncLiveMenu);
    },
    onToggleLiveOutput: () => {
      liveManager.setOutputOpen(!liveManager.getState().outputOpen);
      syncLiveMenu();
    },
    onToggleBrowserOutput: async () => {
      const response = await liveManager.setBrowserOutputOpen(!liveManager.getState().browserOutputOpen);
      if (!response.success) await showMessage({ type: 'warning', message: response.error, buttons: ['确定'] });
      syncLiveMenu();
    },
    onCopyBrowserOutput: () => {
      const url = liveManager.getBrowserOutputUrl();
      if (url) clipboard.writeText(url);
    },
    onToggleLivePrivacy: () => {
      liveManager.setSettings({ privacy: !liveManager.getState().settings.privacy });
      syncLiveMenu();
    }
  }));
  Menu.setApplicationMenu(menu);
  ipcMain.on('menuStateChanged', (event, payload) => {
    if (!isTrustedIpc(event, mainWindow)) return;
    lastMenuState = {
      hasVideo: payload?.hasVideo === true,
      isLoaded: payload?.isLoaded === true,
      settingsOpen: payload?.settingsOpen === true,
      capturing: payload?.capturing === true
    };
    syncLiveMenu();
  });
  syncLiveMenu();

  // 检查更新(仅在生产环境)
  //
  // 注意：autoUpdater.checkForUpdatesAndNotify() 返回 Promise。本地打包
  // （未配置 publish / 没有 app-update.yml）时它会 reject，若不 catch 就会变成
  // UnhandledPromiseRejection —— 新版 Node 默认直接终止进程，表现为「App 莫名其妙退出」。
  // 这里统一 catch 并降级为日志，保证没有更新配置时也能正常启动。
  if (!process.env.DEV_SERVER_URL) {
    autoUpdater.checkForUpdatesAndNotify().catch((err) => {
      // 只取首行，避免把整个 HTTP 响应体（含 headers）刷进日志
      const msg = err && err.message ? String(err.message).split('\n')[0] : String(err);
      log.warn('自动更新检查失败（不影响使用）:', msg);
    });
  }
});

app.on('will-quit', () => {
  console.log('应用即将退出');
  state.liveManager?.dispose();
  if (db) {
    db.close();
    console.log('数据库连接已关闭');
  }
});

// 监听更新事件
// mainWindow 可能为 null（窗口尚未创建或已销毁），发送前必须判空，
// 否则 "Cannot read properties of null (reading 'webContents')"。
autoUpdater.on('update-available', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update-available');
  }
});

autoUpdater.on('update-downloaded', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update-downloaded');
  }
});
