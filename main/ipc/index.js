const axios = require('axios');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseSync } = require('subtitle');
const { extractFrame, cleanupTempFile } = require('../videoFrameExtractor');
const { getVideoServerPort, startVideoServer } = require('../services/videoServer');
const review = require('../review');
const learningTime = require('../learningTime');
const { getDailyLearningStats } = require('../dailyLearningStats');
const { buildVideoCacheKey, createVideoCacheManager } = require('../videoCache');
const { createMediaProbeCache } = require('../mediaProbe');
const { decideVideoStrategy: decideVideoStrategyFromProbe } = require('../media/videoStrategy');
const { getFfmpegCapabilities } = require('../media/ffmpegCapabilities');
const { transcodeVideo } = require('../media/videoTranscoder');
const { transcribeVideo, deriveAsrEndpoint } = require('../asr');
const { extractSentenceAudio, saveSentence, getSavedSentences, readSentenceAudio } = require('../sentenceAudio');
const { saveStudyPlan, getCurrentStudyPlan, updatePlanProgress } = require('../studyPlanStore');
const { getExplanationCache, saveExplanationCache, upsertHighlight } = require('../explanationCache');
const { saveDictationAttempt } = require('../dictationStore');
const { resolveAiConfig, getApiKeyStatus, saveApiKey, redactSecret } = require('../services/credentialStore');
const { isTrustedIpc } = require('../services/ipcSecurity');
const {
  authorizeMediaPath,
  isMediaPathAuthorized,
  isMediaPathAuthorizedSync,
  issueMediaToken,
  registerGeneratedAudioFile,
  resolveGeneratedAudioFile,
  deleteControlledAudioFile,
  resolveAllowedAudioFile,
  readAllowedAudioFile
} = require('../services/mediaAccess');

const AI_STREAM_IDLE_TIMEOUT_MS = 120000;
const AI_STREAM_ERROR_BODY_IDLE_TIMEOUT_MS = 15000;
const AI_STREAM_ERROR_BODY_MAX_CHARS = 4096;
// 缓存管理配置
const activeTranscodes = new Map();

const CACHE_CONFIG = {
  maxSize: 1024 * 1024 * 1024, // 1GB 缓存限制
  cleanupInterval: 24 * 60 * 60 * 1000, // 24小时清理一次
  tmpDir: path.join(os.tmpdir(), 'converted-videos')
};

const videoCache = createVideoCacheManager({ directory: CACHE_CONFIG.tmpDir, maxSize: CACHE_CONFIG.maxSize });
const mediaProbeCache = createMediaProbeCache();
const cacheLeases = new Map();
const leaseSenders = new WeakSet();

async function cleanupCache() {
  try { await videoCache.cleanup(); }
  catch (error) { console.error('清理缓存失败:', error.message); }
}

function releaseCacheLease(id, sender) {
  const lease = cacheLeases.get(id);
  if (!lease || lease.sender !== sender) return;
  cacheLeases.delete(id);
  videoCache.release(lease.path);
}

async function holdCacheLease(filePath, sender) {
  await videoCache.retain(filePath);
  if (sender?.isDestroyed?.()) {
    videoCache.release(filePath);
    throw new Error('播放器已关闭');
  }
  const id = crypto.randomUUID();
  cacheLeases.set(id, { path: filePath, sender });
  if (sender?.once && !leaseSenders.has(sender)) {
    leaseSenders.add(sender);
    sender.once('destroyed', () => {
      for (const [leaseId, lease] of cacheLeases) {
        if (lease.sender === sender) releaseCacheLease(leaseId, sender);
      }
      void cleanupCache();
    });
  }
  return id;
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
  const seen = new Set();
  for (const item of parsed) {
    if (!item || item.type !== 'cue' || !item.data || typeof item.data !== 'object') continue;
    const { start, end, text } = item.data;
    if (typeof start !== 'number' || typeof end !== 'number') continue;
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (start < 0 || end <= start) continue;
    if (typeof text !== 'string') continue;
    // Some SRT files were converted from ASS while retaining override blocks,
    // e.g. {\fs16\an2\b0} and {\an8\}. Keep readable text and alignment.
    let position;
    const normalizedText = text.replace(/\{\\[^{}\r\n]*\}/g, block => {
      const alignment = block.match(/\\an([1-9])(?=\\|\})/);
      if (alignment) {
        const value = Number(alignment[1]);
        position = value >= 7 ? 'top' : value >= 4 ? 'middle' : undefined;
      }
      return '';
    }).replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' ').trim();
    if (!normalizedText) continue;
    const key = JSON.stringify([start, end, normalizedText]);
    if (seen.has(key)) continue;
    seen.add(key);
    cues.push({ start: start / 1000, end: end / 1000, text: normalizedText, ...(position ? { position } : {}) });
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
  setInterval(cleanupCache, CACHE_CONFIG.cleanupInterval).unref?.();

  ipcMain.handle('saveApiKey', (event, payload) => {
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
    console.log('【主进程】收到 saveApiKey 请求');
    try {
      return saveApiKey(store, payload);
    } catch (error) {
      const suppliedKey = typeof payload === 'string' ? payload : payload?.apiKey;
      const message = redactSecret(error.message, suppliedKey);
      console.error('【主进程】安全保存 API Key 失败:', message);
      return { success: false, error: message };
    }
  });

  // 只返回配置状态；主进程保留明文凭证，渲染进程不再接收 API Key。
  ipcMain.handle('getApiKey', (event) => {
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
    try {
      return getApiKeyStatus(store);
    } catch (error) {
      console.error('【主进程】读取 API Key 配置失败:', error.message);
      return { success: false, error: error.message };
    }
  });

  // IPC: 获取视频服务器端口
  // 服务未就绪时返回 null，让渲染进程稍后重试。
  ipcMain.handle('getVideoServerPort', (event) => {
    if (!isTrustedIpc(event, getMainWindow())) return null;
    const port = getVideoServerPort();
    if (!port) {
      startVideoServer();
      return null;
    }
    return port;
  });

  ipcMain.handle('getVideoHttpUrl', async (event, videoPath) => {
    if (!isTrustedIpc(event, getMainWindow())) throw new Error('不受信任的 IPC 来源');
    if (!await isMediaPathAuthorized(videoPath, event.sender, { db: state.db, cacheDir: CACHE_CONFIG.tmpDir })) {
      throw new Error('视频未授权，请重新选择或从最近播放打开');
    }
    const port = getVideoServerPort();
    if (!port) {
      startVideoServer();
      return null;
    }
    const token = await issueMediaToken(videoPath, event.sender);
    return `http://127.0.0.1:${port}/video?token=${encodeURIComponent(token)}`;
  });

  // 选择视频文件
  ipcMain.handle('selectVideo', async (event) => {
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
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
        try {
          await authorizeMediaPath(videoPath, event.sender);
        } catch (error) {
          return { success: false, error: `所选视频不可播放: ${error.message}` };
        }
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
  ipcMain.on('loadSubtitle', (event, { subtitlePath, videoPath }) => {
    console.log('【主进程】收到 loadSubtitle 请求，手动加载字幕:', subtitlePath);
    const mainWindow = getMainWindow();
    if (!subtitlePath || !fs.existsSync(subtitlePath)) {
      console.log('【主进程】无效的字幕路径:', subtitlePath);
      mainWindow.webContents.send('subtitleLoaded', {
        success: false,
        videoPath,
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
          videoPath,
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
        videoPath,
        subtitles
      });
    } catch (error) {
      console.error(`【主进程】解析字幕文件失败: ${subtitlePath}`, error);
      mainWindow.webContents.send('subtitleLoaded', {
        success: false,
        videoPath,
        error: `解析字幕失败: ${error.message}`
      });
    }
  });

  // 更新时长统计
  ipcMain.on('updateWatchTime', (event, payload) => {
    if (!isTrustedIpc(event, getMainWindow())) return;
    const { videoId, deltaSeconds, totalTime, sessionTime, currentPosition } = payload || {};
    if (videoId && !isMediaPathAuthorizedSync(videoId, event.sender, { db: state.db, cacheDir: CACHE_CONFIG.tmpDir })) {
      getMainWindow()?.webContents?.send('watchTimeUpdated', { success: false, error: '视频未授权' });
      return;
    }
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
        const today = learningTime.localDateKey();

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
        const today = learningTime.localDateKey();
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
    const db = getDb();
    if (!db) return { totalTime: 0, sessionTime: 0, lastPosition: 0 };
    return learningTime.getWatchTime(db, videoId);
  });

  const recordPlayback = (events, sender) => {
    try {
      if (!state.db) throw new Error('数据库未初始化');
      if (!Array.isArray(events)) throw new Error('无效的播放计时记录');
      for (const event of events) {
        if (event?.mediaType === 'video' && event.videoId
          && !isMediaPathAuthorizedSync(event.videoId, sender, { db: state.db, cacheDir: CACHE_CONFIG.tmpDir })) {
          throw new Error('视频未授权');
        }
      }
      return { success: true, ...learningTime.recordPlayback(state.db, events) };
    } catch (error) {
      console.error('学习计时保存失败:', error.message);
      return { success: false, error: error.message };
    }
  };
  ipcMain.handle('recordPlayback', (event, events) => {
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
    return recordPlayback(events, event.sender);
  });
  // Window teardown uses a synchronous local SQLite flush, so outstanding
  // playback seconds survive even if the renderer exits immediately.
  ipcMain.on('flushPlayback', (event, events) => {
    event.returnValue = isTrustedIpc(event, getMainWindow()) ? recordPlayback(events, event.sender) : { success: false, error: '不受信任的 IPC 来源' };
  });

  ipcMain.handle('getRecentVideos', async (event) => {
    if (!isTrustedIpc(event, getMainWindow()) || !state.db) return [];
    const records = learningTime.getRecentVideos(state.db);
    return Promise.all(records.map(async record => ({
      ...record,
      exists: await fs.promises.stat(record.path).then(stat => stat.isFile()).catch(() => false)
    })));
  });

  ipcMain.handle('relocateVideoProgress', (event, { oldPath, newPath } = {}) => {
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
    try {
      if (!state.db) throw new Error('数据库未初始化');
      if (!isMediaPathAuthorizedSync(newPath, event.sender, { db: state.db, cacheDir: CACHE_CONFIG.tmpDir })) {
        throw new Error('新视频必须由用户重新选择');
      }
      return { success: true, lastPosition: learningTime.relocateVideoProgress(state.db, oldPath, newPath) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('findMatchingSubtitle', (event, videoPath) => {
    if (!isTrustedIpc(event, getMainWindow())
      || !isMediaPathAuthorizedSync(videoPath, event.sender, { db: state.db, cacheDir: CACHE_CONFIG.tmpDir })) return null;
    return learningTime.findMatchingSubtitle(videoPath);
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
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
    if (!await isMediaPathAuthorized(videoPath, event.sender, { db: state.db, cacheDir: CACHE_CONFIG.tmpDir })) {
      return { success: false, error: '视频未授权，请重新选择' };
    }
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

  const resolveAiRequestUrl = (resolved, requestData) => {
    // Preserve the existing custom OCR endpoint without allowing a renderer to
    // send the main-process credential to an arbitrary host.
    if (requestData?.task === 'subtitle_ocr' && requestData?.mode === 'ocr') {
      try { return new URL('/api/vision-ocr', resolved.modelUrl).toString(); } catch (_) {}
    }
    return resolved.modelUrl;
  };

  // IPC：在主进程中发起 AI 请求，避免渲染进程 CORS 限制
  ipcMain.handle('performAIRequest', async (event, { requestData } = {}) => {
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
    let resolved = null;
    try {
      resolved = resolveAiConfig(store);
      if (!resolved.apiKey) return { success: false, error: '缺少 API Key，请先在设置中配置 StepFun API Key' };
      const response = await axios.post(
        resolveAiRequestUrl(resolved, requestData),
        requestData,
        {
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${resolved.apiKey}`
          },
          timeout: 60000
        }
      );
      return { success: true, data: response.data };
    } catch (error) {
      const message = redactSecret(error.message || error.code || 'unknown', resolved?.apiKey);
      console.error('【主进程】AI 请求失败:', message);
      return { success: false, error: message };
    }
  });

  // IPC：流式 AI 请求（SSE）
  ipcMain.handle('performAIStream', async (event, { requestData } = {}) => {
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
    // 生成请求ID用于在渲染进程区分不同流
    const requestId = `ai_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    let resolved = null;
    try {
      resolved = resolveAiConfig(store);
      if (!resolved.apiKey) return { success: false, error: '缺少 API Key，请先在设置中配置 StepFun API Key' };
      const apiUrl = resolveAiRequestUrl(resolved, requestData);
      // 强制启用流式
      const payload = { ...requestData, stream: true };
      console.log(`【主进程】performAIStream 开始 requestId=${requestId} apiUrl=${apiUrl} model=${payload.model}`);
      const response = await axios.post(apiUrl, payload, {
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          Authorization: `Bearer ${resolved.apiKey}`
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
          redactSecret(errBody.slice(0, 1000), resolved.apiKey)
        );
        return { success: false, error: redactSecret(`HTTP ${response.status}: ${errBody.slice(0, 400)}`, resolved.apiKey) };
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

      const redactDiagnostic = (value) => redactSecret(
        typeof value === 'string' ? value : JSON.stringify(value),
        resolved.apiKey
      );
      const finalDiagnostic = (reason) => {
        if (deltaCount === 0) {
          console.warn(`【主进程】SSE 结束 reason=${reason} delta=0 event=${eventCount}`);
          console.warn('【主进程】原始响应前 800 字节:', redactDiagnostic(rawCapture.slice(0, 800)));
          console.warn('【主进程】首个解析后的 data JSON（样本）:', redactDiagnostic(sampleDataStrings.slice(0, 3)));
          const trimmed = rawCapture.trim();
          if (trimmed.startsWith('{')) {
            try {
              const obj = JSON.parse(trimmed);
              const msg = obj?.error?.message || obj?.message || JSON.stringify(obj);
              const safeMsg = redactSecret(msg, resolved.apiKey);
              console.error('【主进程】API 返回非流 JSON 错误:', safeMsg);
              sendError(`API 返回错误: ${safeMsg}`);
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
          console.warn('【主进程】SSE data JSON 解析失败，前 200 字节:', redactDiagnostic(dataStr.slice(0, 200)));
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
        sender: event.sender,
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
        const message = redactSecret(err?.message || err?.code || 'unknown', resolved.apiKey);
        console.error('【主进程】SSE 流错误:', message);
        sendError(message);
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
      const message = redactSecret(error?.message || error?.code || 'unknown', resolved?.apiKey);
      console.error('【主进程】AI 流式请求失败:', message);
      return { success: false, error: message };
    }
  });

  // IPC：主动中止指定的 AI 流
  ipcMain.handle('abortAIStream', async (event, { requestId } = {}) => {
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
    if (!requestId || typeof requestId !== 'string') {
      return { success: false, error: 'requestId 必填' };
    }
    const active = activeAIStreams.get(requestId);
    if (!active || active.sender !== event.sender) {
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
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
    if (!await isMediaPathAuthorized(payload.videoPath, event.sender, { db: state.db, cacheDir: CACHE_CONFIG.tmpDir })) {
      return { success: false, error: '视频未授权，请重新选择' };
    }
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
      activeTranscriptions.set(requestId, { controller, sender: event.sender });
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
          if (payload.publishSubtitles !== false && event?.sender && !event.sender.isDestroyed?.()) {
            event.sender.send('subtitleLoaded', {
              success: true,
              subtitles: result.cues,
              videoPath: payload.videoPath,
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
      if (controller && activeTranscriptions.get(requestId)?.controller === controller) {
        activeTranscriptions.delete(requestId);
      }
    }
  });

  ipcMain.handle('abortTranscribe', async (event, { requestId } = {}) => {
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
    if (!requestId || typeof requestId !== 'string') {
      return { success: false, error: 'requestId 必填' };
    }
    const active = activeTranscriptions.get(requestId);
    if (!active || active.sender !== event.sender) {
      return { success: false, error: '未找到正在进行的转写请求' };
    }
    active.controller.abort();
    return { success: true };
  });

  ipcMain.handle('readVideoFile', (event, filePath) => {
    if (!isTrustedIpc(event, getMainWindow())) throw new Error('不受信任的 IPC 来源');
    if (!isMediaPathAuthorizedSync(filePath, event.sender, { db: state.db, cacheDir: CACHE_CONFIG.tmpDir })) {
      throw new Error('视频未授权');
    }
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
    if (!isTrustedIpc(event, getMainWindow())) return null;
    if (!isMediaPathAuthorizedSync(videoPath, event.sender, { db: state.db, cacheDir: CACHE_CONFIG.tmpDir })) return null;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length <= 0 || length > 8 * 1024 * 1024) return null;
    let fd;
    try {
      fd = await fs.promises.open(videoPath, 'r');
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await fd.read(buffer, 0, length, offset);
      // 如果读取的字节少于请求长度，截断返回
      return bytesRead < length ? buffer.slice(0, bytesRead) : buffer;
    } catch (error) {
      console.error('【主进程】readVideoChunk 错误:', error);
      return null;
    } finally {
      if (fd) await fd.close().catch(() => {});
    }
  });

  // ===== 视频准备：直接播放 / 无损 remux / 仅转音频 / 最后全量转码 =====
  const CACHE_EXTENSIONS = ['mp4', 'webm'];

  function isCacheOutputPath(filePath) {
    return path.dirname(path.resolve(filePath)) === path.resolve(CACHE_CONFIG.tmpDir)
      && /^[a-f0-9]{20}\.(?:mp4|webm)$/i.test(path.basename(filePath));
  }

  async function decideVideoStrategy(inputPath, sourceStat) {
    try {
      // The bundled binary is ffmpeg-only (no ffprobe), so probe via `ffmpeg -i`.
      const info = await mediaProbeCache.get(inputPath, sourceStat);
      let strategy = decideVideoStrategyFromProbe(inputPath, info, null);
      // Encoder discovery is only needed when video really must be encoded.
      // Direct/remux/audio-only opens avoid spawning an extra FFmpeg process.
      if (strategy.action === 'transcode' && strategy.known && process.platform === 'darwin') {
        try {
          const capabilities = await getFfmpegCapabilities();
          strategy = decideVideoStrategyFromProbe(inputPath, info, capabilities);
        } catch (error) {
          console.warn('[ffmpeg] 编码器能力探测失败，使用软件回退:', error.message);
        }
      }
      return { info, strategy };
    } catch (error) {
      console.warn('[probe] 探测失败，将走软件转码路径:', error.message);
      return {
        info: null,
        strategy: decideVideoStrategyFromProbe(inputPath, null, null)
      };
    }
  }

  async function holdExistingCacheOutput(cacheKey, sender) {
    for (const extension of CACHE_EXTENSIONS) {
      const candidate = path.join(CACHE_CONFIG.tmpDir, `${cacheKey}.${extension}`);
      let leaseId;
      try {
        const initial = await fs.promises.stat(candidate);
        if (!initial.isFile() || initial.size === 0) continue;
        // Reserve before trusting the file. A cleanup already under way finishes
        // before retain resolves, so a deleted cache entry is recreated later.
        leaseId = await holdCacheLease(candidate, sender);
        const retained = await fs.promises.stat(candidate);
        if (!retained.isFile() || retained.size === 0) {
          releaseCacheLease(leaseId, sender);
          continue;
        }
        await authorizeMediaPath(candidate, sender);
        return { path: candidate, leaseId };
      } catch (error) {
        if (leaseId) releaseCacheLease(leaseId, sender);
        if (error.code === 'ENOENT') continue;
        throw error;
      }
    }
    return null;
  }

  async function finishCacheHit(filePath, leaseId, sender, extra = {}) {
    if (!cacheLeases.has(leaseId)) throw new Error('播放器已关闭');
    await authorizeMediaPath(filePath, sender);
    const now = new Date();
    await fs.promises.utimes(filePath, now, now).catch(() => {});
    await cleanupCache();
    return { success: true, path: filePath, cacheLeaseId: leaseId, ...extra };
  }

  // prepareVideo: probe once per source version, reuse completed cache outputs,
  // and only encode the streams that are actually incompatible.
  ipcMain.handle('prepareVideo', async (event, inputPath) => {
    let cacheLeaseId;
    let fallbackCacheLeaseId;
    let sourceLeaseId;
    const sender = event?.sender;
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
    try {
      if (!await isMediaPathAuthorized(inputPath, sender, { db: state.db, cacheDir: CACHE_CONFIG.tmpDir })) {
        return { success: false, error: '视频未授权，请重新选择或从最近播放打开' };
      }
      if (!fs.existsSync(inputPath)) return { success: false, error: '文件不存在' };

      // A user may open a converted file directly. Its controlled cache name and
      // extension are sufficient; do not probe an output we already generated.
      if (isCacheOutputPath(inputPath)) {
        sourceLeaseId = await holdCacheLease(inputPath, sender);
        if (!fs.existsSync(inputPath)) throw new Error('缓存文件已被清理，请重新打开源视频');
        const extension = path.extname(inputPath).toLowerCase();
        cacheLeaseId = sourceLeaseId;
        sourceLeaseId = undefined;
        return await finishCacheHit(inputPath, cacheLeaseId, sender, {
          converted: false, strategy: 'direct', mimeType: extension === '.webm' ? 'video/webm' : 'video/mp4'
        });
      }

      const sourceStat = await fs.promises.stat(inputPath);
      const cacheKey = buildVideoCacheKey(inputPath, sourceStat);
      await fs.promises.mkdir(CACHE_CONFIG.tmpDir, { recursive: true });

      // Both legacy libx264 MP4 outputs and new remux/audio-only MP4/WebM outputs
      // are reusable. Checking the source-versioned name avoids probing the
      // source again on subsequent opens, including after an app restart.
      const cached = await holdExistingCacheOutput(cacheKey, sender);
      if (cached) {
        cacheLeaseId = cached.leaseId;
        return await finishCacheHit(cached.path, cacheLeaseId, sender, {
          converted: true, cached: true, strategy: 'cached',
          mimeType: path.extname(cached.path).toLowerCase() === '.webm' ? 'video/webm' : 'video/mp4'
        });
      }

      const { info, strategy } = await decideVideoStrategy(inputPath, sourceStat);
      if (info && !info.hasVideo) throw new Error('未找到可播放的视频流（可能只有封面或音频）');
      const vc = info?.videoCodec || '';
      const ac = info?.audioCodec || '';
      console.log(`[prepareVideo] ${path.basename(inputPath)} codec=${vc}/${ac} format=${info?.formatName || ''} strategy=${strategy.action}`);
      if (strategy.action === 'direct') {
        return { success: true, path: inputPath, converted: false, strategy: strategy.action, mimeType: strategy.mimeType };
      }

      let outputPath = path.join(CACHE_CONFIG.tmpDir, `${cacheKey}.${strategy.extension}`);
      // Reserve before checking or creating the file. Cleanup cannot remove it
      // while preparation, playback, or a late renderer response still holds it.
      cacheLeaseId = await holdCacheLease(outputPath, sender);
      if (strategy.outputFormat === 'webm') {
        // A failed WebM remux/audio-only attempt falls back to H.264/AAC MP4.
        // Reserve that path too so every concurrent waiter retains the final
        // file even if another waiter closes first.
        fallbackCacheLeaseId = await holdCacheLease(
          path.join(CACHE_CONFIG.tmpDir, `${cacheKey}.mp4`), sender
        );
      }
      let conversion = null;
      let outputExists = false;
      try {
        const existing = await fs.promises.stat(outputPath);
        outputExists = existing.isFile() && existing.size > 0;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }

      if (!outputExists) {
        let task = activeTranscodes.get(outputPath);
        if (!task) {
          task = { senders: new Set(), promise: null };
          const current = task;
          const sendProgress = progress => {
            for (const receiver of current.senders) {
              if (receiver?.send && !receiver.isDestroyed?.()) {
                try { receiver.send('conversion-progress', { inputPath, ...progress }); } catch (_) {}
              }
            }
          };
          task.senders.add(sender);
          task.promise = (async () => {
            try {
              conversion = await transcodeVideo({
                inputPath, outputPath, info, strategy, onProgress: sendProgress
              });
              current.result = conversion;
              // Replace a zero-byte/stale placeholder left by an interrupted
              // older run. Windows cannot rename over an existing file.
              await fs.promises.rm(conversion.outputPath, { force: true });
              // Only a fully written and probe-validated file becomes visible.
              await fs.promises.rename(conversion.partialPath, conversion.outputPath);
            } finally {
              await fs.promises.rm(conversion?.partialPath || `${outputPath}.part`, { force: true });
            }
          })().finally(() => { if (activeTranscodes.get(outputPath) === current) activeTranscodes.delete(outputPath); });
          activeTranscodes.set(outputPath, task);
        } else {
          task.senders.add(sender);
        }
        await task.promise;
        conversion = task.result || conversion;
      }

      if (conversion && conversion.outputPath !== outputPath) {
        releaseCacheLease(cacheLeaseId, sender);
        cacheLeaseId = fallbackCacheLeaseId;
        fallbackCacheLeaseId = undefined;
        outputPath = conversion.outputPath;
      }
      if (fallbackCacheLeaseId) {
        releaseCacheLease(fallbackCacheLeaseId, sender);
        fallbackCacheLeaseId = undefined;
      }

      if (!cacheLeases.has(cacheLeaseId)) throw new Error('播放器已关闭');
      await authorizeMediaPath(outputPath, sender);
      const now = new Date();
      await fs.promises.utimes(outputPath, now, now).catch(() => {});
      await cleanupCache();
      return {
        success: true, path: outputPath, converted: true, cacheLeaseId,
        strategy: conversion?.strategy || 'cached', encoder: conversion?.encoder,
        mimeType: conversion?.outputFormat === 'webm' ? 'video/webm'
          : conversion?.outputFormat === 'mp4' ? 'video/mp4' : strategy.mimeType,
        cached: !conversion
      };
    } catch (error) {
      if (cacheLeaseId) releaseCacheLease(cacheLeaseId, sender);
      if (fallbackCacheLeaseId) releaseCacheLease(fallbackCacheLeaseId, sender);
      void cleanupCache();
      console.error('[prepareVideo] 失败:', error.message);
      return { success: false, error: error.message };
    } finally {
      if (sourceLeaseId) { releaseCacheLease(sourceLeaseId, sender); void cleanupCache(); }
    }
  });

  ipcMain.handle('releaseVideoCache', async (event, id) => {
    releaseCacheLease(id, event?.sender);
    await cleanupCache();
    return { success: true };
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
    if (!isTrustedIpc(event, getMainWindow())) return false;
    try {
      if (!await isMediaPathAuthorized(filePath, event.sender, { db: state.db, cacheDir: CACHE_CONFIG.tmpDir })) return false;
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
        return { success: false, error: '字典文件不存在', code: 'DICTIONARY_MISSING' };
      }

      const text = typeof word === 'string' ? word.trim() : '';
      if (!text) return { success: false, error: '请输入有效单词', code: 'INVALID_WORD' };
      const dict = getDictionaryInstance(store);
      let def = dict.lookup(text);
      const lower = text.toLocaleLowerCase('en-US');
      if (!def?.definition && lower !== text) def = dict.lookup(lower);

      if (!def || !def.definition) {
        return { success: false, error: '未找到该单词', code: 'WORD_NOT_FOUND' };
      }

      return {
        success: true,
        data: def.definition
      };
    } catch (error) {
      console.error('字典查询失败:', error);
      return { success: false, error: `无法读取字典：${error.message}`, code: 'DICTIONARY_READ_FAILED' };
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
      const currentDictionary = resolveDictPath(store);
      const result = await dialog.showOpenDialog(getMainWindow(), {
        title: '选择 mdict 字典文件（.mdx）',
        defaultPath: currentDictionary.isCustom ? currentDictionary.path : app.getPath('downloads'),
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

  // 保存学习计划（store 内在事务内校验生成基线，拒绝旧请求覆盖新计划）
  ipcMain.handle('saveStudyPlan', (event, payload) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      return saveStudyPlan(db, payload);
    } catch (error) {
      console.error('保存学习计划失败:', error);
      return { error: error.message };
    }
  });

  // 获取当前学习计划及真实逐日打卡记录
  ipcMain.handle('getCurrentStudyPlan', (event) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      return getCurrentStudyPlan(db);
    } catch (error) {
      console.error('获取学习计划失败:', error);
      return { error: error.message };
    }
  });

  // date 模式按本地日期幂等打卡；progress 模式仅兼容旧客户端
  ipcMain.handle('updatePlanProgress', (event, progress) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      return updatePlanProgress(db, progress);
    } catch (error) {
      console.error('更新学习计划进度失败:', error);
      return { error: error.message };
    }
  });

  // [S7] 已删除：getWordsToReview / getVocabularyCard / updateVocabularyCard / addVocabularyWord / extractWordsFromQueries / getVocabularyStats
  // 这些 handler 全部基于已废弃的 vocabulary / vocabulary_reviews 表，前端改用 highlights 相关 API（getDueHighlights / submitReview / getHighlightsStats / createHighlight）。

  // ===== T1-2: highlights CRUD handlers =====

  ipcMain.handle('extractSentenceAudio', async (event, payload = {}) => {
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
    try {
      const videoPath = learningTime.resolveVideoSource(state.db, payload.videoPath);
      if (!await isMediaPathAuthorized(videoPath, event.sender, { db: state.db, cacheDir: CACHE_CONFIG.tmpDir })) {
        return { success: false, error: '视频未授权，请重新选择' };
      }
      return { success: true, ...await extractSentenceAudio({ ...payload, videoPath }) };
    } catch (error) {
      console.error('提取单句音频失败:', error.message);
      return { success: false, error: error.message || '提取单句音频失败' };
    }
  });

  ipcMain.handle('saveSentence', (event, payload = {}) => {
    try {
      if (!state.db) throw new Error('数据库未初始化');
      return { success: true, sentence: saveSentence(state.db, payload) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('getSavedSentences', () => {
    try {
      if (!state.db) throw new Error('数据库未初始化');
      return { success: true, sentences: getSavedSentences(state.db) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('readSentenceAudio', (event, { id } = {}) => {
    try {
      if (!state.db) throw new Error('数据库未初始化');
      return { success: true, audioBase64: readSentenceAudio(state.db, id) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('saveDictationAttempt', (event, attempt) => {
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
    if (!state.db) return { success: false, error: '数据库未初始化' };
    try {
      saveDictationAttempt(state.db, attempt);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // Explicit context-aware cache reads never fall back to legacy highlights.
  ipcMain.handle('getExplanationCache', (event, payload) => {
    if (!isTrustedIpc(event, getMainWindow())) return { error: '不受信任的 IPC 来源' };
    try {
      return getExplanationCache(getDb(), payload);
    } catch (error) {
      console.error('getExplanationCache error:', error.message);
      return { error: error.message };
    }
  });

  // Cache variant + canonical learning UPSERT are one atomic SQLite transaction.
  ipcMain.handle('saveExplanationCache', (event, payload) => {
    if (!isTrustedIpc(event, getMainWindow())) return { error: '不受信任的 IPC 来源' };
    try {
      return saveExplanationCache(getDb(), payload);
    } catch (error) {
      console.error('saveExplanationCache error:', error.message);
      return { error: error.message };
    }
  });

  // createHighlight (UPSERT by video_path + original_text)
  ipcMain.handle('createHighlight', (event, highlightData) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      const highlight = upsertHighlight(db, highlightData || {}, new Date().toISOString());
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

  // ===== Review queue, scheduling and statistics =====
  ipcMain.handle('getDueHighlights', (event, options = {}) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      return review.getDueHighlights(db, options);
    } catch (error) {
      console.error('getDueHighlights error:', error);
      return { error: error.message };
    }
  });

  ipcMain.handle('submitReview', (event, { id, quality } = {}) => {
    if (!state.db) return { error: '数据库未初始化' };
    try {
      return review.submitReview(state.db, id, quality);
    } catch (error) {
      console.error('submitReview error:', error);
      return { error: error.message };
    }
  });

  ipcMain.handle('getHighlightsStats', () => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      return review.getHighlightsStats(db);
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

  // Daily learning history across highlights, reviews, playback time, and clips.
  ipcMain.handle('getDailyLearningStats', (event, options = {}) => {
    const db = getDb();
    if (!db) return { error: '数据库未初始化' };
    try {
      return getDailyLearningStats(db, options);
    } catch (error) {
      console.error('getDailyLearningStats error:', error);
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
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
    const {
      text,
      voice = 'boyinnansheng',
      model = 'stepaudio-2.5-tts',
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
    if (!['mp3', 'wav', 'flac', 'opus'].includes(format)) {
      return { success: false, error: '不支持的音频格式' };
    }
    let resolved = null;
    try {
      resolved = resolveAiConfig(store);
      if (!resolved.apiKey) return { success: false, error: '缺少 API Key，请先在设置中配置 StepFun API Key' };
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
              Authorization: `Bearer ${resolved.apiKey}`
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
      const fileName = `tts_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${format}`;
      const filePath = path.join(dir, fileName);
      await fs.promises.writeFile(filePath, buf, { flag: 'wx' });
      try {
        registerGeneratedAudioFile(filePath, { storiesDir: dir });
      } catch (error) {
        await fs.promises.rm(filePath, { force: true }).catch(() => {});
        throw error;
      }
      return { success: true, filePath, size: buf.length, format, chunks: buffers.length };
    } catch (error) {
      const rawMessage = error?.response?.data
        ? Buffer.isBuffer(error.response.data)
          ? error.response.data.toString('utf8')
          : JSON.stringify(error.response.data)
        : error.message;
      const msg = redactSecret(rawMessage, resolved?.apiKey);
      console.error('generateTTS 失败:', msg);
      return { success: false, error: msg };
    }
  });

  ipcMain.handle('readAudioFile', async (event, filePath) => {
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
    try {
      if (!filePath || typeof filePath !== 'string') {
        return { success: false, error: 'filePath 必填' };
      }
      const { buffer, size } = await readAllowedAudioFile(filePath, {
        db: state.db,
        storiesDir: getStoriesDir()
      });
      return { success: true, base64: buffer.toString('base64'), size };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('saveStory', (event, payload = {}) => {
    if (!isTrustedIpc(event, getMainWindow())) return { error: '不受信任的 IPC 来源' };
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
      const registeredAudioPath = audioPath
        ? resolveGeneratedAudioFile(audioPath, { storiesDir: getStoriesDir() }).path
        : null;
      const stmt = db.prepare(`
        INSERT INTO stories (title, body_en, body_zh, vocab_words, style, difficulty, model, chat_model, voice, audio_path, audio_size, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      // Migrated legacy tables added created_at without a default. Always write
      // an explicit UTC instant instead of relying on SQLite's column default.
      const createdAt = new Date().toISOString();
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
        registeredAudioPath,
        audioSize,
        createdAt
      );
      return { success: true, id: info.lastInsertRowid };
    } catch (error) {
      console.error('saveStory error:', error);
      return { error: error.message };
    }
  });

  ipcMain.handle('updateStoryAudio', (event, payload = {}) => {
    if (!isTrustedIpc(event, getMainWindow())) return { error: '不受信任的 IPC 来源' };
    const db = getDb();
    if (!db) return { error: '数据库未就绪' };
    try {
      const { id, audioPath, audioSize, voice, model } = payload;
      const registeredAudioPath = audioPath
        ? resolveGeneratedAudioFile(audioPath, { storiesDir: getStoriesDir() }).path
        : null;
      db.prepare(`
        UPDATE stories SET audio_path = ?, audio_size = ?, voice = COALESCE(?, voice), model = COALESCE(?, model)
        WHERE id = ?
      `).run(registeredAudioPath, audioSize || null, voice || null, model || null, id);
      return { success: true };
    } catch (error) {
      console.error('updateStoryAudio error:', error);
      return { error: error.message };
    }
  });

  ipcMain.handle('getStories', (event, { limit = 50, offset = 0 } = {}) => {
    if (!isTrustedIpc(event, getMainWindow())) return { error: '不受信任的 IPC 来源' };
    const db = getDb();
    if (!db) return { error: '数据库未就绪' };
    try {
      const rows = db.prepare(`
        SELECT * FROM stories ORDER BY julianday(created_at) DESC, id DESC LIMIT ? OFFSET ?
      `).all(limit, offset);
      return rows.map((r) => ({ ...r, vocab_words: safeParseJson(r.vocab_words, []) }));
    } catch (error) {
      console.error('getStories error:', error);
      return { error: error.message };
    }
  });

  ipcMain.handle('getStory', (event, { id } = {}) => {
    if (!isTrustedIpc(event, getMainWindow())) return { error: '不受信任的 IPC 来源' };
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

  ipcMain.handle('deleteStory', (event, { id } = {}) => {
    if (!isTrustedIpc(event, getMainWindow())) return { error: '不受信任的 IPC 来源' };
    const db = getDb();
    if (!db) return { error: '数据库未就绪' };
    try {
      return db.transaction(() => {
        const row = db.prepare('SELECT audio_path FROM stories WHERE id = ?').get(id);
        db.prepare('DELETE FROM stories WHERE id = ?').run(id);
        if (row && row.audio_path) {
          const stillReferenced = db.prepare('SELECT audio_path FROM stories WHERE audio_path IS NOT NULL').all()
            .some((other) => {
              if (typeof other.audio_path !== 'string') return false;
              if (other.audio_path === row.audio_path) return true;
              try { return fs.realpathSync(other.audio_path) === fs.realpathSync(row.audio_path); } catch (_) {
                return path.resolve(other.audio_path) === path.resolve(row.audio_path);
              }
            });
          if (!stillReferenced) {
            // Historical paths outside the app directory are deliberately left
            // untouched; only a controlled TTS output may be unlinked.
            try { deleteControlledAudioFile(row.audio_path, { storiesDir: getStoriesDir() }); } catch (_) {}
          }
        }
        return { success: true };
      })();
    } catch (error) {
      console.error('deleteStory error:', error);
      return { error: error.message };
    }
  });

  ipcMain.handle('downloadStoryFile', async (event, payload = {}) => {
    if (!isTrustedIpc(event, getMainWindow())) return { success: false, error: '不受信任的 IPC 来源' };
    try {
      const { suggestedName = 'story', content, sourcePath, mimeFilters } = payload;
      const safeName = path.basename(String(suggestedName || 'story')).replace(/[\0\r\n]/g, '') || 'story';
      const filters = Array.isArray(mimeFilters) && mimeFilters.length
        ? mimeFilters
        : [{ name: 'All Files', extensions: ['*'] }];
      if (sourcePath) {
        await resolveAllowedAudioFile(sourcePath, { db: state.db, storiesDir: getStoriesDir() });
      }
      const defaultPath = path.join(app.getPath('downloads'), safeName);
      const { filePath, canceled } = await dialog.showSaveDialog({ defaultPath, filters });
      if (canceled || !filePath) {
        return { success: false, canceled: true };
      }
      if (sourcePath) {
        // Revalidate and read through a no-follow descriptor after the dialog;
        // never copy directly from a renderer-supplied path.
        const { buffer } = await readAllowedAudioFile(sourcePath, { db: state.db, storiesDir: getStoriesDir() });
        await fs.promises.writeFile(filePath, buffer);
      } else if (typeof content === 'string') {
        await fs.promises.writeFile(filePath, content, 'utf8');
      } else {
        return { success: false, error: '缺少内容' };
      }
      return { success: true, filePath };
    } catch (error) {
      console.error('downloadStoryFile error:', error.message);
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
