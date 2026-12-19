const { app, BrowserWindow, ipcMain, dialog, Menu, protocol } = require('electron');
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
const { startVideoServer } = require('./main/services/videoServer');
const { authorizeMediaPath } = require('./main/services/mediaAccess');
const { isTrustedAppUrl } = require('./main/services/ipcSecurity');

// 注册为安全协议，支持流媒体加载
protocol.registerSchemesAsPrivileged([{ scheme: 'lep', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, bypassCSP: true } }]);

// 创建配置存储实例（此时 userData 已固定为 .../LEP）
const store = new Store();
console.log('配置存储路径:', store.path);

const state = {
  mainWindow: null,
  db: null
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
    mainWindow = null;
    state.mainWindow = null;
  });


  // 打开视频文件函数
  async function openVideoFile() {
    if (!mainWindow) return null;
    
    try {
      const result = await dialog.showOpenDialog(mainWindow, {
        defaultPath: store.get('lastVideoDir') || app.getPath('videos'),
        properties: ['openFile'],
        filters: [
          { name: '视频文件', extensions: ['mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'wmv', 'ts', 'm4v'] }
        ]
      });
      
      console.log('【主进程】文件选择结果:', result);
      
      if (!result.canceled && result.filePaths.length > 0) {
        const videoPath = result.filePaths[0];
        try {
          await authorizeMediaPath(videoPath, mainWindow.webContents);
        } catch (error) {
          console.warn('【主进程】所选视频未获授权:', error.message);
          return null;
        }
        store.set('lastVideoDir', path.dirname(videoPath));
        const videoName = path.basename(videoPath);
        
        if (mainWindow && !mainWindow.isDestroyed()) {
          
          mainWindow.webContents.send('videoSelectedFromMenu', { 
            success: true, 
            path: videoPath, 
            name: videoName 
          });
        } else {
          console.warn('【主进程】尝试发送 videoSelectedFromMenu 时 mainWindow 不可用');
        }
        return videoPath;
      } else {
        
        return null;
      }
    } catch (error) {
      console.error('【主进程】文件选择对话框出错:', error);
      return null;
    }
  }
  // 定义加载字幕菜单项使用的函数
  async function loadSubtitle() {
    if (!mainWindow) return;
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      defaultPath: store.get('lastVideoDir') || app.getPath('videos'),
      properties: ['openFile'],
      // 只列真正支持的格式：底层 subtitle 包仅支持 SRT / VTT
      filters: [{ name: '字幕文件', extensions: ['srt', 'vtt'] }]
    });
    if (canceled || filePaths.length === 0) return;
    // 调用现有的 loadSubtitle 事件处理逻辑
    ipcMain.emit('loadSubtitle', null, { videoPath: null, subtitlePath: filePaths[0] });
  }

  // 在应用就绪后创建菜单前，添加平台判断
  const isMac = process.platform === 'darwin';

  // --- 定义最终的菜单模板 ---
  const finalMenuTemplate = [
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' }, // 典型的 macOS 服务菜单
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    }] : []),
    {
      label: '文件', 
      submenu: [
        {
          label: '打开视频...',
          accelerator: 'CmdOrCtrl+O',
          click: async () => {
            await openVideoFile(); // 确保 openVideoFile 函数存在并正确工作
          }
        },
        {
          label: '加载字幕', // 确保 loadSubtitle 函数存在
          accelerator: 'CmdOrCtrl+L',
          click: async () => {
            await loadSubtitle(); // 你的加载字幕逻辑
          }
        },
        { type: 'separator' },
        { // <--- 这是新的 API Key 设置菜单项
          label: '设置 API Key...',
          accelerator: 'CmdOrCtrl+Shift+A', // 可以给一个不同的快捷键
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              
              mainWindow.webContents.send('openApiKeySettings');
            } else {
              console.error('【主进程】尝试发送 openApiKeySettings 时 mainWindow 不可用');
            }
          }
        },
        ...(isMac ? [] : [{ type: 'separator' } , { role: 'quit' }]) // Windows/Linux 的退出
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { role: 'close' }
      ]
    },
    {
      role: 'help',
      submenu: [
        {
          label: 'Learn More',
          click: async () => {
            const { shell } = require('electron');
            await shell.openExternal('https://mlcore-engine.uk');
          }
        }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(finalMenuTemplate);
  Menu.setApplicationMenu(menu);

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
