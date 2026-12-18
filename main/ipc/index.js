const axios = require('axios');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseSync } = require('subtitle');
const { extractFrame, cleanupTempFile } = require('../videoFrameExtractor');
const { ffmpeg } = require('../media/ffmpeg');
const { getVideoServerPort, startVideoServer } = require('../services/videoServer');
const { calculateSM2, nextReviewStatus } = require('../srs');
const { buildVideoCacheKey } = require('../videoCache');
const { probeMedia } = require('../mediaProbe');
const { transcribeVideo, deriveAsrEndpoint } = require('../asr');

const algorithm = 'aes-256-cbc';
const encryptionSecret = crypto.createHash('sha256').update('lep-very-secret-key-replace-me').digest('base64').substring(0, 32);
// IV 必须是 16 字节
const iv = Buffer.from('lepinitialvector', 'utf8'); // 固定 IV 也是不推荐的，但简化了演示
const DEFAULT_AI_MODEL_URL = 'https://api.stepfun.com/v1/chat/completions';
const LEGACY_AI_MODEL_URLS = new Set([
  'https://open.bigmodel.cn/api/paas/v4/chat/completions'
]);
const AI_STREAM_IDLE_TIMEOUT_MS = 120000;
const AI_STREAM_ERROR_BODY_IDLE_TIMEOUT_MS = 15000;
const AI_STREAM_ERROR_BODY_MAX_CHARS = 4096;

// 加密函数
function encrypt(text) {
  try {
    const cipher = crypto.createCipheriv(algorithm, Buffer.from(encryptionSecret), iv);
    let encrypted = cipher.update(text, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    return encrypted;
  } catch (error) {
    console.error('加密失败:', error);
    return null;
  }
}

// 解密函数
function decrypt(encryptedHex) {
  try {
    const decipher = crypto.createDecipheriv(algorithm, Buffer.from(encryptionSecret), iv);
    let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch (error) {
    console.error('解密失败:', error);
    return null;
  }
}

function getEnvValue(keys) {
  for (const key of keys) {
    const value = process.env[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return '';
}

function normalizeModelUrl(rawUrl) {
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!url) return '';

  if (LEGACY_AI_MODEL_URLS.has(url)) {
    return DEFAULT_AI_MODEL_URL;
  }

  try {
    const parsed = new URL(url);
    if (/(^|\.)bigmodel\.cn$/.test(parsed.hostname)) {
      return DEFAULT_AI_MODEL_URL;
    }
  } catch (_) {}

  return url;
}

function resolveAiConfig(store) {
  const encryptedApiKey = store.get('encryptedApiKey');
  let storedApiKey = null;
  if (encryptedApiKey) {
    const decryptedApiKey = decrypt(encryptedApiKey);
    if (decryptedApiKey !== null) {
      storedApiKey = decryptedApiKey;
    } else {
      console.error('【主进程】解密 API Key 失败');
      store.delete('encryptedApiKey');
    }
  }

  const storedModelUrlRaw = store.get('modelUrl');
  const storedModelUrl = normalizeModelUrl(storedModelUrlRaw);
  if (typeof storedModelUrlRaw === 'string' && storedModelUrlRaw.trim() && storedModelUrl !== storedModelUrlRaw.trim()) {
    store.set('modelUrl', storedModelUrl);
    console.warn('【主进程】检测到旧模型 URL，已自动迁移到 StepFun 默认地址');
  }
  const envApiKey = getEnvValue(['AI_API_KEY', 'STEP_API_KEY', 'REACT_APP_STEP_API_KEY']);
  const envModelUrl = normalizeModelUrl(getEnvValue(['AI_MODEL_URL', 'STEP_API_URL', 'REACT_APP_STEP_API_URL']));

  const apiKeySource = storedApiKey ? 'store' : envApiKey ? 'env' : 'default';
  const modelUrlSource = storedModelUrl ? 'store' : envModelUrl ? 'env' : 'default';

  if (apiKeySource === 'env' || modelUrlSource === 'env') {
    console.warn('【主进程】正在使用环境变量中的 AI 配置，请在设置中保存以避免生产环境误用');
  }

  return {
    apiKey: storedApiKey || envApiKey || null,
    modelUrl: storedModelUrl || envModelUrl || DEFAULT_AI_MODEL_URL,
    source: {
      apiKey: apiKeySource,
      modelUrl: modelUrlSource
    }
  };
}

// 缓存管理配置
const activeTranscodes = new Map();

const CACHE_CONFIG = {
  maxSize: 1024 * 1024 * 1024, // 1GB 缓存限制
  cleanupInterval: 24 * 60 * 60 * 1000, // 24小时清理一次
  tmpDir: path.join(os.tmpdir(), 'converted-videos')
};

// 缓存管理函数
async function cleanupCache() {
  try {
    if (!fs.existsSync(CACHE_CONFIG.tmpDir)) return;

    const files = await fs.promises.readdir(CACHE_CONFIG.tmpDir);
    let totalSize = 0;
    const fileStats = [];

    // 获取所有文件信息
    for (const file of files) {
      const filePath = path.join(CACHE_CONFIG.tmpDir, file);
      // Never delete an in-progress transcode.
      if (file.endsWith('.part')) continue;
      const stats = await fs.promises.stat(filePath);
      totalSize += stats.size;
      fileStats.push({
        path: filePath,
        size: stats.size,
        mtime: stats.mtime
      });
    }

    // 如果总大小超过限制，按最后修改时间排序并删除最旧的文件
    if (totalSize > CACHE_CONFIG.maxSize) {
      fileStats.sort((a, b) => a.mtime - b.mtime);
      let currentSize = totalSize;

      for (const file of fileStats) {
        if (currentSize <= CACHE_CONFIG.maxSize) break;
        await fs.promises.unlink(file.path);
        currentSize -= file.size;
        console.log(`清理缓存文件: ${file.path}`);
      }
    }
  } catch (error) {
    console.error('清理缓存失败:', error);
  }
}

// 添加字典文件路径
// 默认路径（随应用打包或手动放进 resources/dictionary/）
const DEFAULT_DICT_PATH = path.join(__dirname, '..', '..', 'resources', 'dictionary', '美国传统词典双解.mdx');

// 添加字典实例缓存
let dictInstance = null;
let dictInstancePath = null;

/**
 * 解析当前生效的字典路径。
 * 优先级：用户在设置里自选的路径 > 默认路径。
 * 自选路径失效（文件被删/移动）时回退到默认路径。
 */
function resolveDictPath(store) {
  const custom = store && typeof store.get === 'function' ? store.get('dictionaryPath') : null;
  if (custom && fs.existsSync(custom)) {
    return { path: custom, isCustom: true };
  }
  return { path: DEFAULT_DICT_PATH, isCustom: false };
}

// 检查字典文件是否存在
function checkDictionaryFile(store) {
  const { path: dictPath } = resolveDictPath(store);
  try {
    if (!fs.existsSync(dictPath)) {
      console.error('字典文件不存在:', dictPath);
      return false;
    }
    return true;
  } catch (error) {
    console.error('检查字典文件失败:', error);
    return false;
  }
}

// 获取字典实例（路径变化时自动重建）
function getDictionaryInstance(store) {
  const { path: dictPath } = resolveDictPath(store);
  if (!dictInstance || dictInstancePath !== dictPath) {
    const { MDX } = require('js-mdict');
    dictInstance = new MDX(dictPath);
    dictInstancePath = dictPath;
  }
  return dictInstance;
}

// better-sqlite3 statements are immutable and reusable. Cache per database so tests
 // and future reconnects never reuse a statement belonging to a closed handle.
const statementCaches = new WeakMap();
const databaseProxies = new WeakMap();
function getCachedDatabase(database) {
  if (!database) return null;
  if (databaseProxies.has(database)) return databaseProxies.get(database);
  let cache = statementCaches.get(database);
  if (!cache) {
    cache = new Map();
    statementCaches.set(database, cache);
  }
  const proxy = new Proxy(database, {
    get(target, property) {
      if (property !== 'prepare') return target[property];
      return (sql) => {
        if (cache.has(sql)) return cache.get(sql);
        const statement = target.prepare(sql);
        if (cache.size >= 128) cache.delete(cache.keys().next().value);
        cache.set(sql, statement);
        return statement;
      };
    }
  });
  databaseProxies.set(database, proxy);
  return proxy;
}

/**
 * 把 subtitle 包 parseSync 的原始输出归一化为渲染层使用的扁平结构：
 * [{ type: 'cue', data: { start: ms, end: ms, text } }, ...] -> [{ start, end, text }]
 * start/end 统一为秒，过滤非法 cue（非 cue 项、非有限数字、end <= start、空文本）
 * 并按 start 升序排序。
 */
function normalizeSubtitleCues(parsed) {
  if (!Array.isArray(parsed)) return [];
  const cues = [];
  for (const item of parsed) {
    if (!item || item.type !== 'cue' || !item.data || typeof item.data !== 'object') continue;
    const { start, end, text } = item.data;
    if (typeof start !== 'number' || typeof end !== 'number') continue;
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (start < 0 || end <= start) continue;
    if (typeof text !== 'string') continue;
    const normalizedText = text.trim();
    if (!normalizedText) continue;
    cues.push({ start: start / 1000, end: end / 1000, text: normalizedText });
  }
  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  return cues;
}

function registerIpcHandlers({ app, ipcMain, dialog, BrowserWindow, store, state, autoUpdater }) {
  const getMainWindow = () => state.mainWindow;
  const getDb = () => getCachedDatabase(state.db);
  const getLastVideoDir = () => store.get('lastVideoDir') || app.getPath('videos');
  const activeAIStreams = new Map();
  const activeTranscriptions = new Map();

  // 定期清理缓存
  setInterval(cleanupCache, CACHE_CONFIG.cleanupInterval);

  ipcMain.handle('saveApiKey', (event, payload) => {
    console.log('【主进程】收到 saveApiKey 请求');
    try {
      const { apiKey, modelUrl } = typeof payload === 'string' ? { apiKey: payload } : (payload || {});
      // 保存 Model URL（支持清空重置）
      if (typeof modelUrl === 'string') {
        const normalizedModelUrl = normalizeModelUrl(modelUrl);
        if (normalizedModelUrl) {
          store.set('modelUrl', normalizedModelUrl);
          console.log('【主进程】Model URL 已保存');
        } else {
          store.delete('modelUrl');
          console.log('【主进程】Model URL 已清除，将回退到默认值');
        }
      }

      // 处理 API Key
      if (!apiKey) {
        console.log('【主进程】API Key 为空，清除存储');
        store.delete('encryptedApiKey');
        return { success: true, message: 'API Key 已清除' };
      }

      const encryptedApiKey = encrypt(apiKey);
      if (encryptedApiKey) {
        store.set('encryptedApiKey', encryptedApiKey);
        console.log('【主进程】加密后的 API Key 已保存');
        return { success: true };
      } else {
        console.error('【主进程】加密 API Key 失败');
        return { success: false, error: '加密失败' };
      }
    } catch (error) {
      console.error('【主进程】保存 API Key 时出错:', error);
      return { success: false, error: error.message };
    }
  });

  // 获取 API Key
  ipcMain.handle('getApiKey', (event) => {
    console.log('【主进程】收到 getApiKey 请求');
    try {
      const resolved = resolveAiConfig(store);
      if (resolved.apiKey) {
        console.log('【主进程】成功返回 API Key');
      } else {
        console.log('【主进程】未找到可用的 API Key');
      }
      return { success: true, apiKey: resolved.apiKey, modelUrl: resolved.modelUrl, source: resolved.source };
    } catch (error) {
      console.error('【主进程】获取 API Key 时出错:', error);
      return { success: false, error: error.message };
    }
  });

  // IPC: 获取视频服务器端口
  // 服务未就绪时返回 null，让渲染进程稍后重试。
  ipcMain.handle('getVideoServerPort', () => {
    const port = getVideoServerPort();
    if (!port) {
      startVideoServer();
      return null;
    }
    return port;
  });

  // 选择视频文件
  ipcMain.handle('selectVideo', async (event) => {
    console.log('【主进程】收到selectVideo请求');
    try {
      const result = await dialog.showOpenDialog(getMainWindow(), {
        defaultPath: getLastVideoDir(),
        properties: ['openFile'],
        filters: [
          { name: '视频文件', extensions: ['mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'wmv', 'ts', 'm4v'] }
        ]
      });

      console.log('文件选择结果:', result);

      if (!result.canceled && result.filePaths.length > 0) {
        const videoPath = result.filePaths[0];
        store.set('lastVideoDir', path.dirname(videoPath));
        const videoName = path.basename(videoPath);
        const subtitlePath = null; // 不再自动查找字幕，手动加载
        return {
          success: true,
          path: videoPath,
          name: videoName,
          subtitlePath: subtitlePath
        };
      } else {
        return { success: false, canceled: true };
      }
    } catch (error) {
      console.error('文件选择对话框出错:', error);
      return { success: false, error: error.message };
    }
  });

  // 选择字幕文件
  ipcMain.handle('selectSubtitle', async (event, { videoPath }) => {
    console.log('【主进程】收到selectSubtitle请求');
    try {
      const defaultDir = videoPath ? path.dirname(videoPath) : getLastVideoDir();

      const result = await dialog.showOpenDialog(getMainWindow(), {
        defaultPath: defaultDir,
        properties: ['openFile'],
        filters: [
          // 只列真正支持的格式：底层 subtitle 包仅支持 SRT / VTT，
          // ASS/SSA 选进来只会得到一句看不懂的解析报错。
          { name: '字幕文件', extensions: ['srt', 'vtt'] }
        ]
      });

      console.log('字幕文件选择结果:', result);

      if (!result.canceled && result.filePaths.length > 0) {
        const subtitlePath = result.filePaths[0];
        return {
          success: true,
          path: subtitlePath
        };
      } else {
        return { success: false, canceled: true };
      }
    } catch (error) {
      console.error('字幕文件选择对话框出错:', error);
      return { success: false, error: error.message };
    }
  });

  // 加载字幕文件
  ipcMain.on('loadSubtitle', (event, { subtitlePath }) => {
    console.log('【主进程】收到 loadSubtitle 请求，手动加载字幕:', subtitlePath);
    const mainWindow = getMainWindow();
    if (!subtitlePath || !fs.existsSync(subtitlePath)) {
      console.log('【主进程】无效的字幕路径:', subtitlePath);
      mainWindow.webContents.send('subtitleLoaded', {
        success: false,
        error: '请手动选择有效的字幕文件'
      });
      return;
    }
    try {
      // subtitle 包只支持 SRT / VTT。ASS/SSA 硬解析会抛
      // "expected timestamp at row 1" 这种对用户毫无意义的错，
      // 这里提前拦截并给出可操作的提示。
      const ext = path.extname(subtitlePath).toLowerCase();
      if (ext === '.ass' || ext === '.ssa') {
        mainWindow.webContents.send('subtitleLoaded', {
          success: false,
          error: '暂不支持 ASS/SSA 字幕，请先转换为 SRT 或 VTT 格式'
        });
        return;
      }

      const subtitleContent = fs.readFileSync(subtitlePath, 'utf8');
      const parsedSubtitles = parseSync(subtitleContent);
      const subtitles = normalizeSubtitleCues(parsedSubtitles);
      console.log(
        `【主进程】成功解析字幕文件: ${subtitlePath}, 原始 ${Array.isArray(parsedSubtitles) ? parsedSubtitles.length : 0} 条, 有效 ${subtitles.length} 条`
      );
      mainWindow.webContents.send('subtitleLoaded', {
        success: true,
        subtitles
      });
    } catch (error) {
      console.error(`【主进程】解析字幕文件失败: ${subtitlePath}`, error);
      mainWindow.webContents.send('subtitleLoaded', {
        success: false,
        error: `解析字幕失败: ${error.message}`
      });
    }
  });

  // 更新时长统计
  ipcMain.on('updateWatchTime', (event, payload) => {
    const { videoId, deltaSeconds, totalTime, sessionTime, currentPosition } = payload || {};
    console.log('【主进程】收到updateWatchTime请求:', { videoId, deltaSeconds, totalTime, sessionTime, currentPosition });
    const db = getDb();
    const mainWindow = getMainWindow();
    if (!db) {
      console.error('数据库未初始化，无法更新观看时长');
      mainWindow.webContents.send('watchTimeUpdated', { success: false, error: '数据库未初始化' });
      return;
    }

    try {
      // 使用事务确保数据一致性
      db.transaction(() => {
        const now = new Date().toISOString();
        const today = now.slice(0, 10);

        // 确保 global_usage 行存在
        let gu = db.prepare('SELECT total_time FROM global_usage WHERE id = 1').get();
        if (!gu) {
          db.prepare('INSERT INTO global_usage(id, total_time, created_at, updated_at) VALUES(1, 0, ?, ?)')
            .run(now, now);
          gu = { total_time: 0 };
        }

        // 计算有效增量：优先使用 deltaSeconds；否则用 absolute 与库中差值的非负部分
        let effDelta = 0;
        if (typeof deltaSeconds === 'number' && deltaSeconds > 0) {
          effDelta = deltaSeconds;
        } else if (typeof totalTime === 'number') {
          effDelta = Math.max(0, totalTime - (gu.total_time || 0));
        }

        // 更新全局累计总观看时长（累加）
        db.prepare('UPDATE global_usage SET total_time = total_time + ?, updated_at = ? WHERE id = 1')
          .run(effDelta, now);

        // 处理当日会话时长（累加）
        let du = db.prepare('SELECT session_time FROM daily_usage WHERE date = ?').get(today);
        if (!du) {
          db.prepare('INSERT INTO daily_usage(date, session_time, created_at, updated_at) VALUES(?, 0, ?, ?)')
            .run(today, now, now);
          du = { session_time: 0 };
        }
        let dailyDelta = 0;
        if (typeof deltaSeconds === 'number' && deltaSeconds > 0) {
          dailyDelta = deltaSeconds;
        } else if (typeof sessionTime === 'number') {
          dailyDelta = Math.max(0, sessionTime - (du.session_time || 0));
        }
        db.prepare('UPDATE daily_usage SET session_time = session_time + ?, updated_at = ? WHERE date = ?')
          .run(dailyDelta, now, today);

        // 更新单视频播放进度
        if (videoId) {
          const vp = db.prepare('SELECT last_position FROM video_progress WHERE video_id = ?').get(videoId);
          if (vp) {
            db.prepare('UPDATE video_progress SET last_position = ?, last_watched = ?, updated_at = ? WHERE video_id = ?')
              .run(typeof currentPosition === 'number' ? currentPosition : vp.last_position, now, now, videoId);
          } else {
            db.prepare('INSERT INTO video_progress(video_id, last_position, last_watched, created_at, updated_at) VALUES(?, ?, ?, ?, ?)')
              .run(videoId, typeof currentPosition === 'number' ? currentPosition : 0, now, now, now);
          }
        }
      })();

      // 发送成功响应（返回当前库内值）
      try {
        const today = new Date().toISOString().slice(0, 10);
        const gu2 = db.prepare('SELECT total_time FROM global_usage WHERE id = 1').get();
        const du2 = db.prepare('SELECT session_time FROM daily_usage WHERE date = ?').get(today);
        mainWindow.webContents.send('watchTimeUpdated', {
          success: true,
          data: {
            totalTime: gu2?.total_time || 0,
            sessionTime: du2?.session_time || 0,
            currentPosition
          }
        });
      } catch (_) {}
    } catch (error) {
      console.error('【主进程】更新观看时长失败:', error);
      mainWindow.webContents.send('watchTimeUpdated', {
        success: false,
        error: error.message
      });
    }
  });

  // 获取视频的观看时长记录
  ipcMain.handle('getWatchTime', (event, { videoId }) => {
    console.log('【主进程】收到getWatchTime请求:', { videoId });
    const db = getDb();
    if (!db) return { totalTime: 0, sessionTime: 0, lastPosition: 0 };

    const today = new Date().toISOString().slice(0, 10);
    // 全局累计
    const gu = db.prepare('SELECT total_time FROM global_usage WHERE id = 1').get();
    const totalTime = gu ? gu.total_time : 0;
    // 当日会话
    const du = db.prepare('SELECT session_time FROM daily_usage WHERE date = ?').get(today);
    const sessionTime = du ? du.session_time : 0;
    // 视频进度
    const vp = db.prepare('SELECT last_position FROM video_progress WHERE video_id = ?').get(videoId);
    const lastPosition = vp ? vp.last_position : 0;

    console.log('【主进程】返回观看时长:', { totalTime, sessionTime, lastPosition });
    return { totalTime, sessionTime, lastPosition };
  });

  // [post-ts-migration cleanup] 已删除：saveLearningRecord / getLearningRecords /
  // checkDatabaseStatus / deleteLearningRecord / getLearningStats —— 它们读写
  // learning_records 或 ai_queries（均已废弃），且前端无任何调用方。

  // 文件选择器对话框
  ipcMain.handle('dialog:openFile', async (event, options) => {
    const result = await dialog.showOpenDialog(getMainWindow(), options);
    return result;
  });

  // [post-ts-migration cleanup] 已删除 getWatchingStats（无前端调用方，watch_time 表也未在使用）

  // 新增: 处理提取视频帧请求
  ipcMain.handle('extract-frame', async (event, { videoPath, timestamp }) => {
    console.log(`【主进程】收到 extract-frame 请求: ${videoPath} @ ${timestamp}s`);
    try {
      const framePath = await extractFrame(videoPath, timestamp);
      const imageBuffer = await fs.promises.readFile(framePath);
      const base64Image = imageBuffer.toString('base64');
      const mimeType = 'image/jpeg';
      const dataUrl = `data:${mimeType};base64,${base64Image}`;
      cleanupTempFile(framePath);
      return { success: true, dataUrl: dataUrl };
    } catch (error) {
      console.error('【主进程】处理 extract-frame 请求失败:', error);
      return { success: false, error: error.message };
    }
  });

  // [S7] 已删除：saveAiQuery / getCachedAiQuery / saveQueryHistory / getAiQueriesToday
  // 这些 handler 对应的 ai_queries / query_history 表已废弃，统一走 highlights。

  // 添加IPC处理器让渲染进程可以触发安装更新
  ipcMain.handle('install-update', () => {
    autoUpdater.quitAndInstall();
  });

  // IPC：在主进程中发起 AI 请求，避免渲染进程 CORS 限制
  ipcMain.handle('performAIRequest', async (event, { requestData, apiUrl, apiKey }) => {
    try {
      const response = await axios.post(
        apiUrl,
        requestData,
        {
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`
          },
          timeout: 60000
        }
      );
      return { success: true, data: response.data };
    } catch (error) {
      console.error('【主进程】AI 请求失败:', error.message || error.code || 'unknown');
      return { success: false, error: error.message };
    }
  });

  // IPC：流式 AI 请求（SSE）
  ipcMain.handle('performAIStream', async (event, { requestData, apiUrl, apiKey }) => {
    // 生成请求ID用于在渲染进程区分不同流
    const requestId = `ai_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    try {
      // 强制启用流式
      const payload = { ...requestData, stream: true };
      console.log(`【主进程】performAIStream 开始 requestId=${requestId} apiUrl=${apiUrl} model=${payload.model}`);
      const response = await axios.post(apiUrl, payload, {
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          Authorization: `Bearer ${apiKey}`
        },
        responseType: 'stream',
        timeout: 120000,
        validateStatus: () => true // 自己处理错误，让非 2xx 也能读 body
      });
      console.log(`【主进程】performAIStream 收到响应 status=${response.status} content-type=${response.headers?.['content-type']}`);

      if (response.status >= 400) {
        // 读取完整错误 body 再报：加空闲超时与最大长度，避免对端挂住时永远不返回
        const errorBody = await new Promise((resolve) => {
          const errorStream = response.data;
          let acc = '';
          let done = false;
          let timer = null;
          let truncated = false;

          if (!errorStream || typeof errorStream.on !== 'function') {
            resolve({ body: '', timedOut: false, truncated: false });
            return;
          }

          const cleanup = () => {
            if (timer) {
              clearTimeout(timer);
              timer = null;
            }
            if (typeof errorStream.removeListener === 'function') {
              errorStream.removeListener('data', onData);
              errorStream.removeListener('end', onEnd);
              errorStream.removeListener('error', onError);
              errorStream.removeListener('close', onClose);
            }
          };

          const finish = (timedOut, destroyStream = timedOut) => {
            if (done) return;
            done = true;
            cleanup();
            if (destroyStream) {
              try { errorStream.destroy(); } catch (_) {}
            }
            resolve({ body: acc, timedOut, truncated });
          };

          const armTimer = () => {
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => finish(true), AI_STREAM_ERROR_BODY_IDLE_TIMEOUT_MS);
          };

          const onData = (chunk) => {
            if (done) return;
            armTimer();
            acc += chunk.toString('utf8');
            if (acc.length > AI_STREAM_ERROR_BODY_MAX_CHARS) {
              acc = acc.slice(0, AI_STREAM_ERROR_BODY_MAX_CHARS);
              truncated = true;
              // 超过最大长度限制立即停止读取并销毁错误流
              finish(false, true);
            }
          };
          const onEnd = () => finish(false);
          const onError = () => finish(false);
          const onClose = () => finish(false);

          errorStream.on('data', onData);
          errorStream.on('end', onEnd);
          errorStream.on('error', onError);
          errorStream.on('close', onClose);
          armTimer();
        });

        if (errorBody.timedOut) {
          console.error(`【主进程】AI 流式 HTTP ${response.status} 错误 body 读取超时，已销毁流`);
          return { success: false, error: `HTTP ${response.status}: 读取错误响应超时` };
        }

        const errBody = errorBody.body || '';
        console.error(
          `【主进程】AI 流式 HTTP ${response.status} 错误 body${errorBody.truncated ? '（已截断）' : ''}:`,
          errBody.slice(0, 1000)
        );
        return { success: false, error: `HTTP ${response.status}: ${errBody.slice(0, 400)}` };
      }

      const stream = response.data; // Node Readable
      let buffer = '';
      let deltaCount = 0;
      let eventCount = 0;
      let rawCapture = '';
      const sampleDataStrings = [];
      let idleTimer = null;
      let settled = false;

      const clearIdleTimer = () => {
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
      };

      const cleanupActiveStream = () => {
        const active = activeAIStreams.get(requestId);
        if (active && active.stream === stream) {
          activeAIStreams.delete(requestId);
        }
      };

      const safeSend = (payload) => {
        try {
          if (event?.sender && !event.sender.isDestroyed()) {
            event.sender.send('ai-stream', payload);
          }
        } catch (e) {
          console.error('【主进程】发送 ai-stream 事件失败:', e);
        }
      };

      const sendDelta = (content) => {
        if (settled) return;
        if (content && typeof content === 'string' && content.length > 0) {
          safeSend({ requestId, type: 'delta', content });
        }
      };

      const sendHeartbeat = () => {
        if (settled) return;
        safeSend({ requestId, type: 'heartbeat' });
      };

      const sendComplete = (extra = {}) => {
        if (settled) return;
        settled = true;
        clearIdleTimer();
        cleanupActiveStream();
        safeSend({ requestId, type: 'complete', ...extra });
      };

      const sendError = (message) => {
        if (settled) return;
        settled = true;
        clearIdleTimer();
        cleanupActiveStream();
        safeSend({ requestId, type: 'error', message });
      };

      const finalDiagnostic = (reason) => {
        if (deltaCount === 0) {
          console.warn(`【主进程】SSE 结束 reason=${reason} delta=0 event=${eventCount}`);
          console.warn('【主进程】原始响应前 800 字节:', rawCapture.slice(0, 800));
          console.warn('【主进程】首个解析后的 data JSON（样本）:', sampleDataStrings.slice(0, 3));
          const trimmed = rawCapture.trim();
          if (trimmed.startsWith('{')) {
            try {
              const obj = JSON.parse(trimmed);
              const msg = obj?.error?.message || obj?.message || JSON.stringify(obj);
              console.error('【主进程】API 返回非流 JSON 错误:', msg);
              sendError(`API 返回错误: ${msg}`);
              return true;
            } catch (_) { /* fall through */ }
          }
        } else {
          console.log(`【主进程】SSE 结束 reason=${reason} delta=${deltaCount} event=${eventCount} requestId=${requestId}`);
        }
        return false;
      };

      const processEventChunk = (chunkStr) => {
        if (settled) return;
        const lines = chunkStr.split('\n');
        const dataLines = [];
        for (const line of lines) {
          if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trim());
          }
        }
        if (dataLines.length === 0) return;
        const dataStr = dataLines.join('\n');
        if (dataStr === '[DONE]') {
          finalDiagnostic('[DONE]');
          sendComplete();
          clearIdleTimer();
          try { stream.destroy(); } catch (_) {}
          return;
        }
        eventCount++;
        try {
          const json = JSON.parse(dataStr);
          if (sampleDataStrings.length < 3) {
            sampleDataStrings.push(json);
          }
          // 兼容多种返回结构（含 StepFun 的可能变体）。注意：
          // step-3 / step-3.5-flash 等推理模型会把中间思考写入 delta.reasoning，
          // 我们绝对不能把 reasoning 当作 content 输出 —— 那是思维链，不是答案。
          const choice = json?.choices?.[0] || {};
          const deltaObj = choice?.delta || {};
          const messageObj = choice?.message || {};
          const reasoningPiece =
            (typeof deltaObj.reasoning === 'string' && deltaObj.reasoning) ||
            (typeof deltaObj.reasoning_content === 'string' && deltaObj.reasoning_content) ||
            '';
          const piece =
            (typeof deltaObj.content === 'string' && deltaObj.content) ||
            (typeof messageObj.content === 'string' && messageObj.content) ||
            (typeof choice.text === 'string' && choice.text) ||
            (typeof json.text === 'string' && json.text) ||
            (typeof json?.data?.text === 'string' && json.data.text) ||
            (typeof json?.result?.text === 'string' && json.result.text) ||
            '';
          if (typeof piece === 'string' && piece.length > 0) {
            deltaCount++;
            sendDelta(piece);
          } else if (reasoningPiece.length > 0) {
            // 推理模型只产出 reasoning 时发送 heartbeat 保活渲染层超时检测，
            // 但绝不把 reasoning 当作正文发送。
            sendHeartbeat();
          }
        } catch (e) {
          console.warn('【主进程】SSE data JSON 解析失败，前 200 字节:', dataStr.slice(0, 200));
        }
      };

      const resetIdleTimer = () => {
        if (settled) return;
        clearIdleTimer();
        idleTimer = setTimeout(() => {
          idleTimer = null;
          if (settled) return;
          sendError('AI 流式响应超时');
          try { stream.destroy(); } catch (_) {}
        }, AI_STREAM_IDLE_TIMEOUT_MS);
      };

      activeAIStreams.set(requestId, {
        stream,
        abort: () => {
          if (settled) return;
          sendError('请求已取消');
          try { stream.destroy(); } catch (e) {
            console.error('【主进程】销毁 AI 流失败:', e);
          }
        }
      });
      resetIdleTimer();

      stream.on('data', (chunk) => {
        if (settled) return;
        resetIdleTimer();
        try {
          const text = chunk.toString('utf8');
          if (rawCapture.length < 2000) rawCapture += text;
          buffer += text;
          const parts = buffer.split('\n\n');
          buffer = parts.pop() || '';
          for (const part of parts) {
            if (part.trim().length > 0) processEventChunk(part);
          }
        } catch (e) {
          console.error('【主进程】处理流数据失败:', e);
        }
      });

      stream.on('end', () => {
        clearIdleTimer();
        cleanupActiveStream();
        if (settled) return;
        if (finalDiagnostic('end')) return;
        sendComplete();
      });

      stream.on('error', (err) => {
        clearIdleTimer();
        cleanupActiveStream();
        console.error('【主进程】SSE 流错误:', err?.message || err?.code || 'unknown');
        sendError(err?.message || 'SSE 流错误');
      });

      stream.on('close', () => {
        clearIdleTimer();
        cleanupActiveStream();
        if (settled) return;
        if (finalDiagnostic('close')) return;
        sendComplete();
      });

      // 立即返回请求ID，让渲染进程开始监听
      return { success: true, requestId };
    } catch (error) {
      console.error('【主进程】AI 流式请求失败:', error.message || error.code || 'unknown');
      return { success: false, error: error?.message || 'AI 流式请求失败' };
    }
  });

  // IPC：主动中止指定的 AI 流
  ipcMain.handle('abortAIStream', async (event, { requestId } = {}) => {
    if (!requestId || typeof requestId !== 'string') {
      return { success: false, error: 'requestId 必填' };
    }
    const active = activeAIStreams.get(requestId);
    if (!active) {
      return { success: false, error: '未找到对应的 AI 流' };
    }
    try {
      active.abort();
      return { success: true };
    } catch (error) {
      console.error('【主进程】abortAIStream 失败:', error);
      activeAIStreams.delete(requestId);
      return { success: false, error: error?.message || '终止 AI 流失败' };
    }
  });

  // IPC：无字幕视频 AI 自动转写（StepFun ASR SSE）
  ipcMain.handle('transcribeVideo', async (event, payload = {}) => {
    const suppliedRequestId = payload.requestId;
    if (suppliedRequestId !== undefined && suppliedRequestId !== null && typeof suppliedRequestId !== 'string') {
      return { success: false, error: 'requestId 必须是字符串' };
    }
    const requestId = suppliedRequestId || `asr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const sendProgress = (phase, values = {}) => {
      const progress = {
        requestId,
        phase,
        chunkIndex: 0,
        totalChunks: 0,
        percent: 0,
        ...values
      };
      try {
        if (event?.sender && !event.sender.isDestroyed?.()) {
          event.sender.send('asr-progress', progress);
        }
      } catch (error) {
        console.warn('【ASR】发送进度失败:', error?.message || error);
      }
    };

    let controller = null;
    try {
      if (activeTranscriptions.has(requestId)) {
        throw new Error('requestId 正在使用中，请为本次转写生成新的 ID');
      }
      const resolved = resolveAiConfig(store);
      if (!resolved.apiKey) {
        throw new Error('缺少 API Key，请先在设置中配置 StepFun API Key');
      }
      controller = new AbortController();
      activeTranscriptions.set(requestId, controller);
      const result = await transcribeVideo({
        videoPath: payload.videoPath,
        requestId,
        model: payload.model || 'stepaudio-2.5-asr',
        language: payload.language || 'en',
        startTime: payload.startTime,
        duration: payload.duration,
        apiKey: resolved.apiKey,
        endpoint: deriveAsrEndpoint(resolved.modelUrl),
        signal: controller.signal,
        onProgress: (progress) => sendProgress(progress.phase, progress)
      });

      if (result.canceled) {
        sendProgress('canceled', { percent: 0, message: '转写已取消' });
      } else if (!result.success) {
        sendProgress('error', { percent: 0, message: result.error || '转写失败' });
      } else {
        sendProgress('done', {
          chunkIndex: Math.max(0, (result.chunks || 1) - 1),
          totalChunks: result.chunks || 1,
          percent: 100,
          message: result.cached ? '已使用转写缓存' : '字幕转写完成'
        });
        try {
          if (event?.sender && !event.sender.isDestroyed?.()) {
            event.sender.send('subtitleLoaded', {
              success: true,
              subtitles: result.cues,
              source: 'asr'
            });
          }
        } catch (error) {
          console.warn('【ASR】推送字幕失败:', error?.message || error);
        }
      }
      return result;
    } catch (error) {
      const canceled = Boolean(controller?.signal.aborted);
      if (canceled) {
        sendProgress('canceled', { percent: 0, message: '转写已取消' });
        return { success: false, canceled: true };
      }
      const message = error?.message || '视频转写失败，请稍后重试';
      console.error('【主进程】transcribeVideo 失败:', message);
      sendProgress('error', { percent: 0, message });
      return { success: false, error: message };
    } finally {
      if (controller && activeTranscriptions.get(requestId) === controller) {
        activeTranscriptions.delete(requestId);
      }
    }
  });

  ipcMain.handle('abortTranscribe', async (event, { requestId } = {}) => {
    if (!requestId || typeof requestId !== 'string') {
      return { success: false, error: 'requestId 必填' };
    }
    const controller = activeTranscriptions.get(requestId);
    if (!controller) {
      return { success: false, error: '未找到正在进行的转写请求' };
    }
    controller.abort();
    return { success: true };
  });

  ipcMain.handle('readVideoFile', (event, filePath) => {
    try {
      // 读取视频文件并返回数据
      return fs.readFileSync(filePath);
    } catch (error) {
      console.error('【主进程】读取视频文件失败:', error);
      throw error;
    }
  });

  // 新增：分段读取视频数据接口，返回指定偏移和长度的 Buffer
  ipcMain.handle('readVideoChunk', async (event, videoPath, offset, length) => {
    try {
      const fd = await fs.promises.open(videoPath, 'r');
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await fd.read(buffer, 0, length, offset);
      await fd.close();
      // 如果读取的字节少于请求长度，截断返回
      return bytesRead < length ? buffer.slice(0, bytesRead) : buffer;
    } catch (error) {
      console.error('【主进程】readVideoChunk 错误:', error);
      return null;
    }
  });

  // ===== 视频准备：智能 codec 检测，能直接播就不转 =====
  // 浏览器内的 Chromium 可以播 H.264/AAC 容器无关；只有 codec 不兼容才转码。
  const VIDEO_PLAYABLE_CODECS = new Set(["h264", "avc1", "avc"]);
  const AUDIO_PLAYABLE_CODECS = new Set(["aac", "mp4a"]);

  async function decideVideoStrategy(inputPath) {
    try {
      // The bundled binary is ffmpeg-only (no ffprobe), so probe via `ffmpeg -i`.
      const info = await probeMedia(inputPath);
      const vc = info.videoCodec;
      const ac = info.audioCodec;
      const formatName = info.formatName;
      const isMp4Container = /mp4|m4v|mov/.test(formatName);
      const isMatroska = /matroska|webm/.test(formatName);
      const playableCodec = VIDEO_PLAYABLE_CODECS.has(vc) && (!info.hasAudio || AUDIO_PLAYABLE_CODECS.has(ac));
      // mp4 / mov 容器 + H.264/AAC：直接放
      // mkv / webm 容器 + H.264/AAC：Chromium 也能放（webm/mkv 大部分支持）
      const directPlay = playableCodec && (isMp4Container || isMatroska);
      return { directPlay, vc, ac, formatName, duration: info.duration };
    } catch (err) {
      console.warn("[probe] 探测失败，将走转码路径:", err.message);
      return { directPlay: false, vc: "", ac: "", formatName: "", duration: 0, error: err.message };
    }
  }


  // prepareVideo: 探测 codec，能直接播就不转，否则转 H.264/AAC mp4
  ipcMain.handle('prepareVideo', async (event, inputPath) => {
    try {
      if (!fs.existsSync(inputPath)) {
        return { success: false, error: '文件不存在' };
      }

      const { directPlay, vc, ac, formatName } = await decideVideoStrategy(inputPath);
      console.log(`[prepareVideo] ${path.basename(inputPath)} codec=${vc}/${ac} format=${formatName} directPlay=${directPlay}`);

      if (directPlay) {
        return { success: true, path: inputPath, converted: false };
      }

      // 需要转码
      if (!fs.existsSync(CACHE_CONFIG.tmpDir)) {
        await fs.promises.mkdir(CACHE_CONFIG.tmpDir, { recursive: true });
      }
      const sourceStat = await fs.promises.stat(inputPath);
      const cacheKey = buildVideoCacheKey(inputPath, sourceStat);
      const outputPath = path.join(CACHE_CONFIG.tmpDir, `${cacheKey}.mp4`);

      if (!fs.existsSync(outputPath)) {
        if (activeTranscodes.has(cacheKey)) {
          await activeTranscodes.get(cacheKey);
        } else {
          const transcode = (async () => {
            const partialPath = `${outputPath}.part`;
            try {
              await new Promise((resolve, reject) => {
                ffmpeg(inputPath)
                  .outputOptions(['-preset veryfast', '-crf 28', '-movflags faststart', '-threads 0'])
                  .output(partialPath)
                  .videoCodec('libx264')
                  .audioCodec('aac')
                  .format('mp4')
                  .on('end', resolve)
                  .on('error', reject)
                  .run();
              });
              await fs.promises.rename(partialPath, outputPath);
            } finally {
              await fs.promises.rm(partialPath, { force: true });
            }
          })();
          activeTranscodes.set(cacheKey, transcode);
          try {
            await transcode;
          } finally {
            activeTranscodes.delete(cacheKey);
          }
        }
      }

      await cleanupCache();
      return { success: true, path: outputPath, converted: true };
    } catch (error) {
      console.error('[prepareVideo] 失败:', error.message);
      return { success: false, error: error.message };
    }
  });

  // 添加清理缓存的 IPC 处理程序
  ipcMain.handle('cleanupVideoCache', async () => {
    try {
      await cleanupCache();
      return { success: true };
    } catch (error) {
      console.error('清理视频缓存失败:', error);
      return { success: false, error: error.message };
    }
  });

  // 检查文件是否存在
  ipcMain.handle('checkFileExists', async (event, filePath) => {
    try {
      await fs.promises.access(filePath);
      return true;
    } catch {
      return false;
    }
  });

  // 确保目录存在
  ipcMain.handle('ensureDirectoryExists', async (event, dirPath) => {
    try {
      if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
        console.log('创建目录:', dirPath);
      }
      return true;
    } catch (error) {
      console.error('创建目录失败:', error);
      return false;
    }
  });

  // 添加字典查询的IPC处理
  ipcMain.handle('lookupWord', async (event, word) => {
    try {
      if (!checkDictionaryFile(store)) {
        throw new Error('字典文件不存在');
      }

      const dict = getDictionaryInstance(store);
      const def = dict.lookup(word);

      if (!def || !def.definition) {
        return { success: false, error: '未找到该单词' };
      }

      return {
        success: true,
        data: def.definition
      };
    } catch (error) {
      console.error('字典查询失败:', error);
      return { success: false, error: error.message };
    }
  });

  // 字典状态：供渲染层判断能否用本地字典，以及在缺失时引导用户自选文件
  ipcMain.handle('getDictionaryStatus', () => {
    const { path: dictPath, isCustom } = resolveDictPath(store);
    return {
      exists: fs.existsSync(dictPath),
      path: dictPath,
      isCustom,
      defaultPath: DEFAULT_DICT_PATH
    };
  });

  // 让用户自选 .mdx 字典文件；选择后写入 electron-store 并重置实例缓存
  ipcMain.handle('selectDictionaryFile', async () => {
    try {
      const result = await dialog.showOpenDialog(getMainWindow(), {
        title: '选择 mdict 字典文件（.mdx）',
        properties: ['openFile'],
        filters: [{ name: 'MDict Dictionary', extensions: ['mdx'] }]
      });
      if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
        return { canceled: true };
      }
      const picked = result.filePaths[0];
      if (!fs.existsSync(picked)) {
        return { success: false, error: '文件不存在' };
      }
      // 先验证能加载，避免存进去一个坏路径
      try {
        const { MDX } = require('js-mdict');
        new MDX(picked);
      } catch (e) {
        return { success: false, error: `无法加载该字典文件: ${e.message}` };
      }

      store.set('dictionaryPath', picked);
      dictInstance = null;
      dictInstancePath = null;
      return { success: true, exists: true, path: picked, isCustom: true };
    } catch (error) {
      console.error('选择字典文件失败:', error);
      return { success: false, error: error.message };
    }
  });

  // 导出今日学习记录为 PDF
  ipcMain.handle('export-learning-today-pdf', async (event, { html, title, suggestedName }) => {
    let tempWin = null;
    try {
      if (!html || typeof html !== 'string' || html.trim().length === 0) {
        return { success: false, error: '空的HTML内容' };
      }

      // 包装完整HTML文档，附带基础样式
      const fullHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"/>`
        + `<title>${title || '学习记录'}</title>`
        + `<style>
        /* 更紧凑的打印版式：小字号、窄边距、允许分割记录 */
        :root { --base-font: 9pt; --h1: 11pt; --h2: 10pt; --code: 8pt; }
        html, body { height: 100%; }
        body {
          font-family: -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica, Arial, sans-serif;
          color: #111;
          font-size: var(--base-font);
          line-height: 1.3;
          padding: 0;
          margin: 0;
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
          word-wrap: break-word;
          overflow-wrap: anywhere;
          hyphens: auto;
          letter-spacing: 0.1px;
        }
        .container { padding: 4mm 4mm; }
        h1 { font-size: var(--h1); margin: 0 0 4pt; color: #0b5fff; }
        h2 { font-size: var(--h2); margin: 6pt 0 3pt; color: #0b5fff; }
        strong { color: #0b5fff; font-weight: 600; }
        code { background: #fff6e6; color: #b85c00; padding: 1px 2px; border-radius: 2px; font-size: var(--code); }
        .phonetic { color: #0a7b83; font-weight: 600; }
        .record {
          break-inside: auto; /* 允许在记录内部分页以提升紧凑度 */
          page-break-inside: auto;
          margin: 0 0 4pt;
          padding-bottom: 3pt;
          border-bottom: 0.25pt solid #eee;
        }
        .record:last-child { border-bottom: none; }
        @page { size: A4; margin: 8mm 8mm; }
      </style>`
        + `</head><body><div class="container">${html}</div></body></html>`;

      tempWin = new BrowserWindow({
        show: false,
        width: 794, // 约A4宽（96DPI参考）
        height: 1123,
        webPreferences: {
          sandbox: true
        }
      });

      await tempWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(fullHtml));

      const pdfBuffer = await tempWin.webContents.printToPDF({
        marginsType: 1, // 默认边距
        printBackground: true,
        pageSize: 'A4',
        landscape: false,
        preferCSSPageSize: true
      });

      const defaultName = (suggestedName && suggestedName.endsWith('.pdf'))
        ? suggestedName
        : `learning-${new Date().toISOString().slice(0, 10)}.pdf`;
      const defaultPath = path.join(app.getPath('documents'), defaultName);

      const { filePath, canceled } = await dialog.showSaveDialog({
        title: '保存学习记录PDF',
        defaultPath,
        filters: [{ name: 'PDF', extensions: ['pdf'] }]
      });
      if (canceled || !filePath) {
        return { success: false, canceled: true };
      }

      await fs.promises.writeFile(filePath, pdfBuffer);
      return { success: true, filePath };
    } catch (error) {
      console.error('【主进程】导出PDF失败:', error);
      return { success: false, error: error.message || '导出PDF失败' };
    } finally {
      try { if (tempWin && !tempWin.isDestroyed()) tempWin.destroy(); } catch (_) {}
    }
  });

  // ==================== 学习Agent相关IPC处理 ====================

  // [S7] 已删除：getLearningOverview / analyzeLearningPattern / getLearningReport / getWordFrequencyStats
  // 这些 handler 全部基于已废弃的 ai_queries 表，前端改为直接聚合 highlights。

  // 保存学习计划
  ipcMain.handle('saveStudyPlan', (event, payload) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };

    try {
      const planData = payload?.planData || payload?.planText || JSON.stringify(payload?.plan || payload?.structuredPlan || {}, null, 2);
      const structuredPlan = payload?.structuredPlan || payload?.plan || {};
      const days = payload?.days || structuredPlan?.days || 7;
      const createdAt = payload?.createdAt || new Date().toISOString();

      if (!planData) {
        return { error: '学习计划内容不能为空' };
      }

      // 将旧计划标记为completed
      db.prepare('UPDATE study_plans SET status = ? WHERE status = ?').run('completed', 'active');

      const stmt = db.prepare(`
      INSERT INTO study_plans (plan_data, structured_plan, days, status, created_at, updated_at)
      VALUES (?, ?, ?, 'active', ?, ?)
    `);

      stmt.run(
        planData,
        JSON.stringify(structuredPlan),
        days,
        createdAt,
        new Date().toISOString()
      );

      return { success: true };
    } catch (error) {
      console.error('保存学习计划失败:', error);
      return { error: error.message };
    }
  });

  // 获取当前学习计划
  ipcMain.handle('getCurrentStudyPlan', (event) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };

    try {
      const plan = db.prepare(`
      SELECT * FROM study_plans 
      WHERE status = 'active' 
      ORDER BY created_at DESC 
      LIMIT 1
    `).get();

      if (!plan) return null;

      return {
        ...plan,
        structuredPlan: plan.structured_plan ? JSON.parse(plan.structured_plan) : null
      };
    } catch (error) {
      console.error('获取学习计划失败:', error);
      return { error: error.message };
    }
  });

  // 更新学习计划进度
  ipcMain.handle('updatePlanProgress', (event, progress) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };

    try {
      db.prepare(`
      UPDATE study_plans 
      SET progress = ?, updated_at = ? 
      WHERE status = 'active'
    `).run(progress.progress || 0, new Date().toISOString());

      return { success: true };
    } catch (error) {
      console.error('更新学习计划进度失败:', error);
      return { error: error.message };
    }
  });

  // [S7] 已删除：getWordsToReview / getVocabularyCard / updateVocabularyCard / addVocabularyWord / extractWordsFromQueries / getVocabularyStats
  // 这些 handler 全部基于已废弃的 vocabulary / vocabulary_reviews 表，前端改用 highlights 相关 API（getDueHighlights / submitReview / getHighlightsStats / createHighlight）。

  // ===== T1-2: highlights CRUD handlers =====

  // createHighlight (UPSERT by video_path + original_text)
  ipcMain.handle('createHighlight', (event, highlightData) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      const now = new Date().toISOString();
      const {
        video_path, video_title, start_time, end_time, original_text,
        context_before, context_after, explanation, user_note,
        language, status, ease, interval, repetitions, next_review, last_review
      } = highlightData || {};

      const text = (original_text || '').trim();
      if (!text) return { error: 'original_text required' };

      // OCR 场景 video_path 可能没传，统一存 '' 而不是 null（让 UNIQUE 索引可去重）
      const vp = video_path || '';
      const id = require('crypto').randomUUID();

      db.prepare(`
        INSERT INTO highlights (
          id, video_path, video_title, start_time, end_time, original_text,
          context_before, context_after, explanation, user_note, language,
          status, ease, interval, repetitions, next_review, last_review,
          query_count, last_queried_at, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
        ON CONFLICT(video_path, original_text) DO UPDATE SET
          query_count = query_count + 1,
          last_queried_at = excluded.last_queried_at,
          explanation = COALESCE(excluded.explanation, explanation),
          language = COALESCE(excluded.language, language),
          context_before = COALESCE(excluded.context_before, context_before),
          context_after = COALESCE(excluded.context_after, context_after),
          start_time = COALESCE(excluded.start_time, start_time),
          end_time = COALESCE(excluded.end_time, end_time),
          updated_at = excluded.updated_at
      `).run(
        id, vp, video_title || null, start_time ?? null, end_time ?? null,
        text, context_before || null, context_after || null,
        explanation || null, user_note || null, language || null,
        status || 'learning', ease ?? 2.5, interval ?? 0, repetitions ?? 0,
        next_review || null, last_review || null, now, now, now
      );

      const highlight = db.prepare(
        'SELECT * FROM highlights WHERE video_path = ? AND original_text = ?'
      ).get(vp, text);
      return { success: true, id: highlight.id, highlight };
    } catch (error) {
      console.error('createHighlight error:', error);
      return { error: error.message };
    }
  });

  // getHighlights (by video or status)
  ipcMain.handle('getHighlights', (event, { videoPath, status, limit = 100, offset = 0 } = {}) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      let sql = 'SELECT * FROM highlights WHERE 1=1';
      const params = [];

      if (videoPath) {
        sql += ' AND video_path = ?';
        params.push(videoPath);
      }
      if (status) {
        sql += ' AND status = ?';
        params.push(status);
      }

      sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
      params.push(limit, offset);

      const highlights = db.prepare(sql).all(...params);
      return { highlights, total: highlights.length };
    } catch (error) {
      console.error('getHighlights error:', error);
      return { error: error.message };
    }
  });

  // getHighlight
  ipcMain.handle('getHighlight', (event, { id }) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      if (!id) return { error: 'id is required' };
      const highlight = db.prepare('SELECT * FROM highlights WHERE id = ?').get(id);
      if (!highlight) return { error: 'Not found' };
      return highlight;
    } catch (error) {
      console.error('getHighlight error:', error);
      return { error: error.message };
    }
  });

  // updateHighlight
  ipcMain.handle('findHighlight', (event, { videoPath, text } = {}) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      // 复用 highlights 的 UNIQUE(video_path, original_text) 索引，O(1) 命中
      const highlight = db
        .prepare('SELECT * FROM highlights WHERE video_path = ? AND original_text = ?')
        .get(videoPath || '', text);
      return highlight || null;
    } catch (error) {
      console.error('findHighlight error:', error);
      return { error: error.message };
    }
  });

  ipcMain.handle('updateHighlight', (event, { id, ...fields }) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      if (!id) return { error: 'id is required' };

      const allowedFields = ['explanation', 'user_note', 'status', 'ease', 'interval', 'repetitions', 'next_review', 'last_review'];
      const updates = [];
      const params = [];

      for (const field of allowedFields) {
        if (fields[field] !== undefined) {
          updates.push(`${field} = ?`);
          params.push(fields[field]);
        }
      }

      if (updates.length === 0) return { error: 'No fields to update' };

      updates.push('updated_at = ?');
      params.push(new Date().toISOString());
      params.push(id);

      db.prepare(`UPDATE highlights SET ${updates.join(', ')} WHERE id = ?`).run(...params);
      return { success: true };
    } catch (error) {
      console.error('updateHighlight error:', error);
      return { error: error.message };
    }
  });

  // deleteHighlight
  ipcMain.handle('deleteHighlight', (event, { id }) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      if (!id) return { error: 'id is required' };
      db.prepare('DELETE FROM highlights WHERE id = ?').run(id);
      return { success: true };
    } catch (error) {
      console.error('deleteHighlight error:', error);
      return { error: error.message };
    }
  });

  // ===== T1-3: SRS handlers =====

  // SM-2 与状态流转已抽到 main/srs.js（纯函数，可单测）

  // getDueHighlights
  ipcMain.handle('getDueHighlights', (event, { limit = 20, status, excludeStatus } = {}) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      const now = new Date().toISOString();
      let sql = 'SELECT * FROM highlights WHERE (next_review IS NULL OR next_review <= ?)';
      const params = [now];

      if (status) {
        sql += ' AND status = ?';
        params.push(status);
      }
      // 复习队列要排除用户主动归档的词，但不能按 status='learning' 过滤 ——
      // 那样 status 已推进到 reviewed/mastered 但还没到期的词会被永久漏掉。
      if (excludeStatus) {
        sql += ' AND (status IS NULL OR status != ?)';
        params.push(excludeStatus);
      }

      sql += ' ORDER BY next_review ASC NULLS FIRST, created_at ASC LIMIT ?';
      params.push(limit);

      const highlights = db.prepare(sql).all(...params);
      return highlights;
    } catch (error) {
      console.error('getDueHighlights error:', error);
      return { error: error.message };
    }
  });

  // submitReview
  ipcMain.handle('submitReview', (event, { id, quality }) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      if (!id) return { error: 'id is required' };
      if (quality === undefined || quality === null) return { error: 'quality is required' };

      // Get current highlight
      const highlight = db.prepare('SELECT * FROM highlights WHERE id = ?').get(id);
      if (!highlight) return { error: 'Highlight not found' };

      // Calculate new SRS values using SM-2
      const { ease, interval, repetitions, next_review } = calculateSM2(highlight, quality);
      // 同步推进学习状态：learning → reviewed → mastered
      const status = nextReviewStatus(highlight.status, quality, repetitions, interval);

      // Update highlight
      db.prepare(`
        UPDATE highlights
        SET ease = ?, interval = ?, repetitions = ?, next_review = ?, status = ?,
            last_review = datetime('now'), updated_at = datetime('now')
        WHERE id = ?
      `).run(ease, interval, repetitions, next_review, status, id);

      return {
        success: true,
        srs_data: { ease, interval, repetitions, next_review },
        status
      };
    } catch (error) {
      console.error('submitReview error:', error);
      return { error: error.message };
    }
  });

  // ===== T1-3 bonus: highlights stats aggregation =====
  ipcMain.handle('getHighlightsStats', () => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      const total = db.prepare('SELECT COUNT(*) as count FROM highlights').get().count;
      const byStatus = db.prepare(`
        SELECT status, COUNT(*) as count FROM highlights GROUP BY status
      `).all();
      const totalVideos = db.prepare(
        'SELECT COUNT(DISTINCT video_path) as count FROM highlights'
      ).get().count;
      const todayReviewed = db.prepare(`
        SELECT COUNT(*) as count FROM highlights
        WHERE date(last_review, 'localtime') = date('now', 'localtime')
      `).get().count;
      // streakDays: 按 last_review 的本地日期，往前数连续天数
      const reviewDays = db.prepare(`
        SELECT DISTINCT date(last_review, 'localtime') as day FROM highlights
        WHERE last_review IS NOT NULL ORDER BY day DESC
      `).all().map(r => r.day);
      let streak = 0;
      for (let i = 0; i < reviewDays.length; i++) {
        const expected = new Date();
        expected.setDate(expected.getDate() - i);
        // 用本地 YYYY-MM-DD 比较
        const expectedKey = `${expected.getFullYear()}-${String(expected.getMonth() + 1).padStart(2, '0')}-${String(expected.getDate()).padStart(2, '0')}`;
        if (reviewDays[i] === expectedKey) streak++;
        else break;
      }
      const statusMap = {};
      byStatus.forEach(r => { statusMap[r.status] = r.count; });
      return {
        totalHighlights: total,
        pendingHighlights: statusMap.pending || 0,
        reviewedHighlights: statusMap.reviewed || 0,
        archivedHighlights: statusMap.archived || 0,
        masteredHighlights: statusMap.mastered || 0,
        totalVideos,
        todayReviewed,
        streakDays: streak
      };
    } catch (error) {
      console.error('getHighlightsStats error:', error);
      return { error: error.message };
    }
  });

  // S5: highlights 每日新增计数（趋势图用）
  ipcMain.handle('getHighlightsDailyCount', (event, { days = 7 } = {}) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      const rows = db.prepare(`
        SELECT date(created_at, 'localtime') as date, COUNT(*) as count
        FROM highlights
        WHERE date(created_at, 'localtime') >= date('now', 'localtime', ?)
        GROUP BY date(created_at, 'localtime')
        ORDER BY date ASC
      `).all(`-${days - 1} days`);

      // 填充缺失日期为 0，保证数组长度 = days
      const map = {};
      rows.forEach(r => { map[r.date] = r.count; });
      const result = [];
      for (let i = days - 1; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        // 必须用本地 YYYY-MM-DD，否则跨午夜会和 SQL 的 date(...,'localtime') 错位一天
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        result.push({ date: key, count: map[key] || 0 });
      }
      return result;
    } catch (error) {
      console.error('getHighlightsDailyCount error:', error);
      return { error: error.message };
    }
  });

  // Query learning records for an arbitrary local-calendar date.
  ipcMain.handle('getHighlightsByDate', (event, { date } = {}) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return { error: '日期格式无效，应为 YYYY-MM-DD' };
    }
    const [year, month, day] = date.split('-').map(Number);
    const parsed = new Date(year, month - 1, day);
    if (parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) {
      return { error: '日期无效' };
    }
    try {
      return db.prepare(`
        SELECT * FROM highlights
        WHERE date(created_at, 'localtime') = ?
        ORDER BY created_at DESC
      `).all(date);
    } catch (error) {
      console.error('getHighlightsByDate error:', error);
      return { error: error.message };
    }
  });

  // S6: 获取今日新增的 highlights（按 created_at 当天 localtime）
  ipcMain.handle('getTodayHighlights', () => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      const rows = db.prepare(`
        SELECT * FROM highlights
        WHERE date(created_at, 'localtime') = date('now', 'localtime')
        ORDER BY created_at DESC
      `).all();
      return rows;
    } catch (error) {
      console.error('getTodayHighlights error:', error);
      return { error: error.message };
    }
  });

  // ===== 故事 / TTS =====
  const STEPFUN_TTS_URL = 'https://api.stepfun.com/v1/audio/speech';

  const getStoriesDir = () => {
    const dir = path.join(app.getPath('userData'), 'stories');
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
    return dir;
  };

  ipcMain.handle('generateTTS', async (event, payload = {}) => {
    const {
      text,
      voice = 'boyinnansheng',
      model = 'stepaudio-2.5-tts',
      apiKey,
      format = 'mp3',
      speed = 1.0,
      instruction = ''
    } = payload;
    if (!text || typeof text !== 'string') {
      return { success: false, error: 'text 必填' };
    }
    if (model === 'step-tts-2') {
      return { success: false, error: 'step-tts-2 已下线，请改用 stepaudio-2.5-tts' };
    }
    if (!apiKey) {
      return { success: false, error: '缺少 API Key' };
    }
    try {
      const cleaned = stripMarkdown(text);
      const chunks = splitForTTS(cleaned, 900);
      const buffers = [];
      const isAudio25 = model === 'stepaudio-2.5-tts';
      const trimmedInstruction = (instruction || '').toString().slice(0, 200).trim();
      for (const chunk of chunks) {
        if (!chunk.trim()) continue;
        const body = { model, input: chunk, voice, response_format: format, speed };
        if (isAudio25 && trimmedInstruction) {
          body.instruction = trimmedInstruction;
        }
        const response = await axios.post(
          STEPFUN_TTS_URL,
          body,
          {
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`
            },
            responseType: 'arraybuffer',
            timeout: 120000
          }
        );
        buffers.push(Buffer.from(response.data));
      }
      if (!buffers.length) return { success: false, error: '文本为空' };
      const buf = Buffer.concat(buffers);
      const dir = getStoriesDir();
      const fileName = `tts_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${format}`;
      const filePath = path.join(dir, fileName);
      await fs.promises.writeFile(filePath, buf);
      return { success: true, filePath, size: buf.length, format, chunks: buffers.length };
    } catch (error) {
      const msg = error?.response?.data
        ? Buffer.isBuffer(error.response.data)
          ? error.response.data.toString('utf8')
          : JSON.stringify(error.response.data)
        : error.message;
      console.error('generateTTS 失败:', msg);
      return { success: false, error: msg };
    }
  });

  ipcMain.handle('readAudioFile', async (event, filePath) => {
    try {
      if (!filePath || typeof filePath !== 'string') {
        return { success: false, error: 'filePath 必填' };
      }
      const buf = await fs.promises.readFile(filePath);
      return { success: true, base64: buf.toString('base64'), size: buf.length };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('saveStory', (event, payload = {}) => {
    const db = getDb();
    if (!db) return { error: '数据库未就绪' };
    try {
      const {
        title = '',
        bodyEn = '',
        bodyZh = '',
        vocabWords = [],
        style = '',
        difficulty = '',
        model = '',
        chatModel = '',
        voice = '',
        audioPath = null,
        audioSize = null
      } = payload;
      const stmt = db.prepare(`
        INSERT INTO stories (title, body_en, body_zh, vocab_words, style, difficulty, model, chat_model, voice, audio_path, audio_size)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const info = stmt.run(
        title,
        bodyEn,
        bodyZh,
        JSON.stringify(vocabWords || []),
        style,
        difficulty,
        model,
        chatModel,
        voice,
        audioPath,
        audioSize
      );
      return { success: true, id: info.lastInsertRowid };
    } catch (error) {
      console.error('saveStory error:', error);
      return { error: error.message };
    }
  });

  ipcMain.handle('updateStoryAudio', (event, payload = {}) => {
    const db = getDb();
    if (!db) return { error: '数据库未就绪' };
    try {
      const { id, audioPath, audioSize, voice, model } = payload;
      db.prepare(`
        UPDATE stories SET audio_path = ?, audio_size = ?, voice = COALESCE(?, voice), model = COALESCE(?, model)
        WHERE id = ?
      `).run(audioPath || null, audioSize || null, voice || null, model || null, id);
      return { success: true };
    } catch (error) {
      console.error('updateStoryAudio error:', error);
      return { error: error.message };
    }
  });

  ipcMain.handle('getStories', (event, { limit = 50, offset = 0 } = {}) => {
    const db = getDb();
    if (!db) return { error: '数据库未就绪' };
    try {
      const rows = db.prepare(`
        SELECT * FROM stories ORDER BY created_at DESC LIMIT ? OFFSET ?
      `).all(limit, offset);
      return rows.map((r) => ({ ...r, vocab_words: safeParseJson(r.vocab_words, []) }));
    } catch (error) {
      console.error('getStories error:', error);
      return { error: error.message };
    }
  });

  ipcMain.handle('getStory', (event, { id } = {}) => {
    const db = getDb();
    if (!db) return { error: '数据库未就绪' };
    try {
      const row = db.prepare('SELECT * FROM stories WHERE id = ?').get(id);
      if (!row) return null;
      return { ...row, vocab_words: safeParseJson(row.vocab_words, []) };
    } catch (error) {
      console.error('getStory error:', error);
      return { error: error.message };
    }
  });

  ipcMain.handle('deleteStory', async (event, { id } = {}) => {
    const db = getDb();
    if (!db) return { error: '数据库未就绪' };
    try {
      const row = db.prepare('SELECT audio_path FROM stories WHERE id = ?').get(id);
      db.prepare('DELETE FROM stories WHERE id = ?').run(id);
      if (row && row.audio_path) {
        try { await fs.promises.unlink(row.audio_path); } catch (_) {}
      }
      return { success: true };
    } catch (error) {
      console.error('deleteStory error:', error);
      return { error: error.message };
    }
  });

  ipcMain.handle('downloadStoryFile', async (event, payload = {}) => {
    try {
      const { suggestedName = 'story', content, sourcePath, mimeFilters } = payload;
      const filters = Array.isArray(mimeFilters) && mimeFilters.length
        ? mimeFilters
        : [{ name: 'All Files', extensions: ['*'] }];
      const defaultPath = path.join(app.getPath('downloads'), suggestedName);
      const { filePath, canceled } = await dialog.showSaveDialog({ defaultPath, filters });
      if (canceled || !filePath) {
        return { success: false, canceled: true };
      }
      if (sourcePath) {
        await fs.promises.copyFile(sourcePath, filePath);
      } else if (typeof content === 'string') {
        await fs.promises.writeFile(filePath, content, 'utf8');
      } else {
        return { success: false, error: '缺少内容' };
      }
      return { success: true, filePath };
    } catch (error) {
      console.error('downloadStoryFile error:', error);
      return { success: false, error: error.message };
    }
  });
}

function safeParseJson(text, fallback) {
  if (!text) return fallback;
  try { return JSON.parse(text); } catch (_) { return fallback; }
}

// 移除 ** 加粗、`code`、# 标题等会被 TTS 念出的 markdown 痕迹
function stripMarkdown(text) {
  return String(text)
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[-*]\s+/gm, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// StepFun TTS 单次输入上限 1000 字符，按句子切片，避免超限。
function splitForTTS(text, maxLen = 900) {
  if (!text) return [];
  if (text.length <= maxLen) return [text];
  // 优先按段落切，再按句子切
  const paragraphs = text.split(/\n{2,}|(?<=[.!?。！？])\s+/);
  const chunks = [];
  let current = '';
  for (const p of paragraphs) {
    if (!p) continue;
    if ((current + ' ' + p).trim().length <= maxLen) {
      current = current ? current + ' ' + p : p;
    } else {
      if (current) chunks.push(current);
      if (p.length <= maxLen) {
        current = p;
      } else {
        // 段落本身超长：按 maxLen 硬切
        let i = 0;
        while (i < p.length) {
          chunks.push(p.slice(i, i + maxLen));
          i += maxLen;
        }
        current = '';
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

module.exports = {
  registerIpcHandlers,
  normalizeSubtitleCues
};
