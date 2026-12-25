// preload.js
// 预加载脚本，将Node.js API暴露给渲染进程

console.log('--- Preload script: START ---');
// 仅引入 Electron IPC
const { contextBridge, ipcRenderer } = require('electron');

// 白名单，列出允许渲染进程调用的IPC通道
const allowedInvokeChannels = [
  'performAIRequest',
  'performAIStream',
  'abortAIStream',
  'transcribeVideo',
  'abortTranscribe',
  'extract-frame',
  'selectSubtitle',
  'selectVideo',
  'getWatchTime',
  'recordPlayback',
  'getRecentVideos',
  'relocateVideoProgress',
  'findMatchingSubtitle',
  'saveApiKey',
  'getApiKey',
  'install-update',
  'getVideoServerPort',
  'getVideoHttpUrl',
  'prepareVideo',
  'releaseVideoCache',
  'cleanupVideoCache',
  'checkFileExists',
  'lookupWord',
  'getDictionaryStatus',
  'selectDictionaryFile',
  'export-learning-today-pdf',
  // 学习计划
  'saveStudyPlan',
  'getCurrentStudyPlan',
  'updatePlanProgress',
  // highlights
  'createHighlight',
  'getHighlights',
  'getHighlight',
  'findHighlight',
  'getExplanationCache',
  'saveExplanationCache',
  'updateHighlight',
  'deleteHighlight',
  'extractSentenceAudio',
  'saveSentence',
  'getSavedSentences',
  'readSentenceAudio',
  'saveDictationAttempt',
  'getDueHighlights',
  'submitReview',
  'getHighlightsStats',
  'getHighlightsDailyCount',
  'getDailyLearningStats',
  'getTodayHighlights',
  'getHighlightsByDate',
  // 故事 / TTS
  'generateTTS',
  'readAudioFile',
  'saveStory',
  'updateStoryAudio',
  'getStories',
  'getStory',
  'deleteStory',
  'downloadStoryFile',
  // 直播模式（主进程负责持久化与窗口管理）
  'getLiveState',
  'setLiveMode',
  'setLiveSettings',
  'setLiveOutputOpen',
  'setLiveBrowserOutputOpen'
];

const allowedSendChannels = [
  'updateWatchTime',
  'loadSubtitle',
  'menuStateChanged',
  'deleteLearningRecord',
  'getLearningStats',
  'publishLiveSnapshot'
];

const allowedReceiveChannels = [
  'watchTime',
  'error',
  'databaseInitError',
  'learningRecords',
  'subtitleLoaded',
  'videoSelectedFromMenu',
  'openApiKeySettings',
  'menuCommand',
  'update-available',
  'update-downloaded',
  'watchTimeUpdated',
  'learningRecordDeleted',
  'learningStats',
  'databaseStatus',
  'ai-stream',
  'asr-progress',
  'conversion-progress',
  'conversion-complete',
  'liveStateChanged'
];

// 高频 IPC 通道（如 ai-stream 每 token 一条）不在生产/测试环境逐条打印日志，
// 仅开发模式输出；错误通道始终保留日志。
const isDevMode = process.env.NODE_ENV === 'development';
const HIGH_FREQUENCY_CHANNELS = new Set([
  'ai-stream',
  'asr-progress',
  'watchTime',
  'watchTimeUpdated',
  'conversion-progress',
  'conversion-complete',
  'menuStateChanged',
  'getWatchTime',
  'updateWatchTime',
  'publishLiveSnapshot',
  'liveStateChanged'
]);
const ERROR_CHANNELS = new Set(['error', 'databaseInitError']);
const SENSITIVE_CHANNELS = new Set(['saveApiKey']);
const shouldLogChannel = (channel) => isDevMode || !HIGH_FREQUENCY_CHANNELS.has(channel);

// 请求频率限制
const rateLimits = new Map();
const RATE_LIMIT_WINDOW = 1000; // 1秒内的请求限制
const RATE_LIMIT_MAX = 5; // 每秒最大请求次数

// 检查速率限制
function checkRateLimit(channel) {
  const now = Date.now();
  const channelLimits = rateLimits.get(channel) || [];
  
  // 清理过期的记录
  const validLimits = channelLimits.filter(time => now - time < RATE_LIMIT_WINDOW);
  
  // 如果超过限制，返回true
  const limit = channel === 'menuStateChanged' ? 30 : RATE_LIMIT_MAX;
  if (validLimits.length >= limit) {
    return true;
  }
  
  // 添加新的请求时间戳
  validLimits.push(now);
  rateLimits.set(channel, validLimits);
  return false;
}

// 使用 contextBridge 暴露 API
contextBridge.exposeInMainWorld('electronAPI', {
  // 调用主进程函数 (通常用于请求数据或执行操作)
  invoke: async (channel, ...args) => {
    if (allowedInvokeChannels.includes(channel)) {
      try {
        if (checkRateLimit(channel)) {
          console.warn(`【Preload】通道被限流: ${channel}`);
          throw new Error(`Rate limit exceeded for channel: ${channel}`);
        }
        if (channel === 'saveSentence') {
          console.log('【Preload】调用 invoke 通道: saveSentence');
        } else if (shouldLogChannel(channel)) {
          // Never log IPC arguments: legacy payloads may still contain keys,
          // prompts, subtitle text, or base64 audio.
          console.log(`【Preload】调用 invoke 通道: ${channel}`);
        }
        const result = await ipcRenderer.invoke(channel, ...args);
        return result;
      } catch (error) {
        if (SENSITIVE_CHANNELS.has(channel)) console.error(`【Preload】invoke 调用失败: ${channel}`);
        else console.error(`【Preload】invoke 调用失败: ${channel}`, error?.code || 'UNKNOWN_ERROR');
        // 确保错误信息被正确传递
        if (error instanceof Error) {
          throw {
            message: error.message,
            stack: error.stack,
            code: error.code || 'UNKNOWN_ERROR'
          };
        } else if (typeof error === 'object') {
          throw {
            message: error.message || '未知错误',
            code: error.code || 'UNKNOWN_ERROR',
            details: error
          };
        } else {
          throw {
            message: String(error),
            code: 'UNKNOWN_ERROR'
          };
        }
      }
    }
    console.error(`【Preload】阻止调用未授权的 invoke 通道: ${channel}`);
    throw new Error(`Unauthorized invoke channel: ${channel}`);
  },
  
  // 发送消息到主进程 (通常用于触发事件，不一定期望直接返回值)
  send: (channel, ...args) => {
    if (allowedSendChannels.includes(channel)) {
      try {
        if (checkRateLimit(channel)) {
          console.warn(`【Preload】通道被限流: ${channel}`);
          throw new Error(`Rate limit exceeded for channel: ${channel}`);
        }
        if (shouldLogChannel(channel)) {
          console.log(`【Preload】发送到 send 通道: ${channel}`);
        }
        ipcRenderer.send(channel, ...args);
      } catch (error) {
        console.error(`【Preload】send 发送失败: ${channel}`, error?.code || 'UNKNOWN_ERROR');
      }
    } else {
      console.error(`【Preload】阻止发送到未授权的 send 通道: ${channel}`);
    }
  },
  
  // 监听来自主进程的消息
  on: (channel, listener) => {
    if (allowedReceiveChannels.includes(channel)) {
      // 使用唯一的包装函数来避免重复注册问题
      const wrappedListener = (event, ...args) => {
        if (ERROR_CHANNELS.has(channel)) {
          console.error(`【Preload】收到IPC错误消息: ${channel}`);
        } else if (shouldLogChannel(channel)) {
          console.log(`【Preload】收到IPC消息: ${channel}`);
        }
        listener(...args);
      };
      
      // 存储包装函数的引用，以便后续可以移除
      ipcRenderer.on(channel, wrappedListener);
      
      // 返回清理函数
      return () => {
        ipcRenderer.removeListener(channel, wrappedListener);
      };
    } else {
      console.error(`【Preload】阻止监听未授权的 receive 通道: ${channel}`);
      return () => {}; 
    }
  },
  
  // 移除特定监听器
  removeListener: (channel, listener) => {
     if (allowedReceiveChannels.includes(channel)) {
       ipcRenderer.removeListener(channel, listener);
     } else {
        console.error(`【Preload】尝试移除未授权通道的监听器: ${channel}`);
     }
  },
  
  // 移除某个通道的所有监听器
  removeAllListeners: (channel) => {
     if (allowedReceiveChannels.includes(channel)) {
       ipcRenderer.removeAllListeners(channel);
     } else {
        console.error(`【Preload】尝试移除未授权通道的所有监听器: ${channel}`);
     }
  },

  // API Key相关
  saveApiKey: ({ apiKey, modelUrl, clearApiKey }) => ipcRenderer.invoke('saveApiKey', { apiKey, modelUrl, clearApiKey }),
  getApiKey: () => ipcRenderer.invoke('getApiKey'),
  
  // ============== 具体功能 API (简化) ============== 
  
  // 帧提取相关
  extractFrame: (videoPath, timestamp) => ipcRenderer.invoke('extract-frame', { videoPath, timestamp }),
  
  // 文件/目录相关
  selectVideo: () => ipcRenderer.invoke('selectVideo'),
  selectSubtitle: (videoPath) => ipcRenderer.invoke('selectSubtitle', { videoPath }),
  
  // 数据库相关
  getWatchTime: (videoId) => {
    if (checkRateLimit('getWatchTime')) {
      throw new Error('Rate limit exceeded for channel: getWatchTime');
    }
    return ipcRenderer.invoke('getWatchTime', { videoId });
  },
  updateWatchTime: (watchTimeData) => ipcRenderer.send('updateWatchTime', watchTimeData),
  recordPlayback: (events) => ipcRenderer.invoke('recordPlayback', events),
  flushPlayback: (events) => ipcRenderer.sendSync('flushPlayback', events),
  getRecentVideos: () => ipcRenderer.invoke('getRecentVideos'),
  relocateVideoProgress: (params) => ipcRenderer.invoke('relocateVideoProgress', params),
  findMatchingSubtitle: (videoPath) => ipcRenderer.invoke('findMatchingSubtitle', videoPath),

  // 系统信息
  platform: process.platform,

  // AI 请求
  performAIRequest: (requestData, apiUrl) => ipcRenderer.invoke('performAIRequest', { requestData, apiUrl }),
  performAIStream: (requestData, apiUrl) => ipcRenderer.invoke('performAIStream', { requestData, apiUrl }),
  abortAIStream: (requestId) => ipcRenderer.invoke('abortAIStream', { requestId }),
  transcribeVideo: (payload) => ipcRenderer.invoke('transcribeVideo', payload),
  abortTranscribe: (payload) => ipcRenderer.invoke('abortTranscribe', payload),

  // 获取本地视频 HTTP 服务端口
  getVideoServerPort: () => ipcRenderer.invoke('getVideoServerPort'),
  // 主进程校验媒体授权并签发临时令牌；渲染进程不能自行拼绝对路径 URL。
  getVideoHttpUrl: async (videoPath) => {
    let url = await ipcRenderer.invoke('getVideoHttpUrl', videoPath);
    if (!url) {
      await new Promise((r) => setTimeout(r, 800));
      url = await ipcRenderer.invoke('getVideoHttpUrl', videoPath);
    }
    if (!url) {
      throw new Error('视频服务端口不可用，无法生成播放地址');
    }
    return url;
  },

  // 视频格式预处理：将 mkv/avi 转换为 mp4
  prepareVideo: (filePath) => ipcRenderer.invoke('prepareVideo', filePath),
  releaseVideoCache: (leaseId) => ipcRenderer.invoke('releaseVideoCache', leaseId),

  // 清理视频缓存
  cleanupVideoCache: () => ipcRenderer.invoke('cleanupVideoCache'),
  // 检查文件是否存在
  checkFileExists: (filePath) => ipcRenderer.invoke('checkFileExists', filePath),

  // 字典查询
  lookupWord: (word) => ipcRenderer.invoke('lookupWord', word),
  getDictionaryStatus: () => ipcRenderer.invoke('getDictionaryStatus'),
  selectDictionaryFile: () => ipcRenderer.invoke('selectDictionaryFile'),

  // ============== 学习计划 ==============
  saveStudyPlan: (data) => ipcRenderer.invoke('saveStudyPlan', data),
  getCurrentStudyPlan: () => ipcRenderer.invoke('getCurrentStudyPlan'),
  updatePlanProgress: (progress) => ipcRenderer.invoke('updatePlanProgress', progress),

  // ============== highlights ==============
  // CRUD
  createHighlight: (highlightData) => ipcRenderer.invoke('createHighlight', highlightData),
  getHighlights: (params) => ipcRenderer.invoke('getHighlights', params),
  getHighlight: (params) => ipcRenderer.invoke('getHighlight', params),
  findHighlight: (params) => ipcRenderer.invoke('findHighlight', params),
  getExplanationCache: (params) => ipcRenderer.invoke('getExplanationCache', params),
  saveExplanationCache: (params) => ipcRenderer.invoke('saveExplanationCache', params),
  updateHighlight: (params) => ipcRenderer.invoke('updateHighlight', params),
  deleteHighlight: (params) => ipcRenderer.invoke('deleteHighlight', params),
  extractSentenceAudio: (range) => ipcRenderer.invoke('extractSentenceAudio', range),
  saveSentence: (clip) => ipcRenderer.invoke('saveSentence', clip),
  getSavedSentences: () => ipcRenderer.invoke('getSavedSentences'),
  readSentenceAudio: (params) => ipcRenderer.invoke('readSentenceAudio', params),
  saveDictationAttempt: (attempt) => ipcRenderer.invoke('saveDictationAttempt', attempt),
  // SRS
  getDueHighlights: (params) => ipcRenderer.invoke('getDueHighlights', params),
  submitReview: (params) => ipcRenderer.invoke('submitReview', params),
  // Stats
  getHighlightsStats: () => ipcRenderer.invoke('getHighlightsStats'),
  getHighlightsDailyCount: (params) => ipcRenderer.invoke('getHighlightsDailyCount', params),
  getDailyLearningStats: (params) => ipcRenderer.invoke('getDailyLearningStats', params),
  getTodayHighlights: () => ipcRenderer.invoke('getTodayHighlights'),
  getHighlightsByDate: (date) => ipcRenderer.invoke('getHighlightsByDate', { date }),

  // ============== 故事 / TTS ==============
  generateTTS: (params) => ipcRenderer.invoke('generateTTS', params),
  readAudioFile: (filePath) => ipcRenderer.invoke('readAudioFile', filePath),
  saveStory: (params) => ipcRenderer.invoke('saveStory', params),
  updateStoryAudio: (params) => ipcRenderer.invoke('updateStoryAudio', params),
  getStories: (params) => ipcRenderer.invoke('getStories', params),
  getStory: (params) => ipcRenderer.invoke('getStory', params),
  deleteStory: (params) => ipcRenderer.invoke('deleteStory', params),
  downloadStoryFile: (params) => ipcRenderer.invoke('downloadStoryFile', params),

  // ============== 直播模式 ==============
  getLiveState: () => ipcRenderer.invoke('getLiveState'),
  setLiveMode: (mode) => ipcRenderer.invoke('setLiveMode', mode),
  setLiveSettings: (settings) => ipcRenderer.invoke('setLiveSettings', settings),
  setLiveOutputOpen: (open) => ipcRenderer.invoke('setLiveOutputOpen', open),
  setLiveBrowserOutputOpen: (open) => ipcRenderer.invoke('setLiveBrowserOutputOpen', open),
  // 高频快照交给主进程合并/节流，不经过通用 invoke/send 频率限制。
  publishLiveSnapshot: (snapshot) => ipcRenderer.send('publishLiveSnapshot', snapshot),
  onLiveState: (listener) => {
    const wrapped = (_event, state) => listener(state);
    ipcRenderer.on('liveStateChanged', wrapped);
    return () => ipcRenderer.removeListener('liveStateChanged', wrapped);
  }
});

console.log('--- Preload script: END ---'); 
