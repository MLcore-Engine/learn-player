/**
 * IPC client wrapper for renderer process.
 * All IPC channel names are centralized here to avoid string literals in callers.
 */
import { getElectronAPI, isElectronAvailable } from './electronApi';
import type { DictationRecord } from '../types/dictationRecord';
import type {
  ElectronAPI,
  IpcListener,
  SelectVideoRawResult,
  SelectVideoResult,
  SelectSubtitleResult,
  ExtractFrameResult,
  WatchTime,
  WatchTimeUpdate,
  PlaybackEvent,
  PlaybackResult,
  RecentVideo,
  RelocateVideoResult,
  SaveApiKeyPayload,
  SaveApiKeyResult,
  MenuCommand,
  MenuState,
  ApiKeyResult,
  PerformAIRequestResult,
  AbortAIStreamResult,
  TranscribeVideoPayload,
  TranscribeVideoResult,
  AbortTranscribeResult,
  AsrProgressPayload,
  ExportPdfPayload,
  ExportPdfResult,
  PrepareVideoResult,
  DictionaryStatus,
  SelectDictionaryResult
} from '../types/ipc';
import type {
  CreateHighlightInput,
  CreateHighlightResult,
  Highlight,
  HighlightsStats,
  HighlightDailyCount,
  DailyLearningStat,
  DailyLearningStatsOptions,
  GetHighlightsOptions,
  GetDueHighlightsOptions,
  SubmitReviewOptions,
  SubmitReviewResult
} from '../types/highlight';
import type {
  CachedExplanation,
  GetExplanationCachePayload,
  SaveExplanationCachePayload,
  SaveExplanationCacheResult
} from '../types/ai';
import type {
  StudyPlanRow,
  SaveStudyPlanPayload,
  SaveStudyPlanResult,
  UpdatePlanProgressPayload,
  UpdatePlanProgressResult
} from '../types/plan';
import type { ExtractSentenceAudioInput, ExtractSentenceAudioResult, SentenceClip, SentenceAudioResult, SaveSentenceResult, SavedSentencesResult } from '../types/sentence';
import type { LiveMode, LiveSettings, LiveSnapshot, LiveState, LiveStateResult } from '../types/live';
import type {
  StoryRow,
  GenerateTTSPayload,
  GenerateTTSResult,
  ReadAudioFileResult,
  SaveStoryPayload,
  SaveStoryResult,
  UpdateStoryAudioPayload,
  DownloadStoryFilePayload,
  DownloadStoryFileResult
} from '../types/story';

export const IPC_CHANNELS = {
  invoke: {
    performAIRequest: 'performAIRequest',
    performAIStream: 'performAIStream',
    abortAIStream: 'abortAIStream',
    transcribeVideo: 'transcribeVideo',
    abortTranscribe: 'abortTranscribe',
    extractFrame: 'extract-frame',
    selectSubtitle: 'selectSubtitle',
    selectVideo: 'selectVideo',
    getWatchTime: 'getWatchTime',
    recordPlayback: 'recordPlayback',
    getRecentVideos: 'getRecentVideos',
    relocateVideoProgress: 'relocateVideoProgress',
    findMatchingSubtitle: 'findMatchingSubtitle',
    saveApiKey: 'saveApiKey',
    getApiKey: 'getApiKey',
    exportLearningTodayPdf: 'export-learning-today-pdf',
    getVideoServerPort: 'getVideoServerPort',
    prepareVideo: 'prepareVideo',
    releaseVideoCache: 'releaseVideoCache',
    cleanupVideoCache: 'cleanupVideoCache',
    checkFileExists: 'checkFileExists',
    lookupWord: 'lookupWord',
    getDictionaryStatus: 'getDictionaryStatus',
    selectDictionaryFile: 'selectDictionaryFile',
    saveStudyPlan: 'saveStudyPlan',
    getCurrentStudyPlan: 'getCurrentStudyPlan',
    updatePlanProgress: 'updatePlanProgress',
    createHighlight: 'createHighlight',
    getHighlights: 'getHighlights',
    getHighlight: 'getHighlight',
    findHighlight: 'findHighlight',
    getExplanationCache: 'getExplanationCache',
    saveExplanationCache: 'saveExplanationCache',
    updateHighlight: 'updateHighlight',
    deleteHighlight: 'deleteHighlight',
    extractSentenceAudio: 'extractSentenceAudio',
    saveSentence: 'saveSentence',
    getSavedSentences: 'getSavedSentences',
    readSentenceAudio: 'readSentenceAudio',
    saveDictationAttempt: 'saveDictationAttempt',
    getDueHighlights: 'getDueHighlights',
    submitReview: 'submitReview',
    getHighlightsStats: 'getHighlightsStats',
    getHighlightsDailyCount: 'getHighlightsDailyCount',
    getDailyLearningStats: 'getDailyLearningStats',
    getTodayHighlights: 'getTodayHighlights',
    getHighlightsByDate: 'getHighlightsByDate',
    generateTTS: 'generateTTS',
    readAudioFile: 'readAudioFile',
    saveStory: 'saveStory',
    updateStoryAudio: 'updateStoryAudio',
    getStories: 'getStories',
    getStory: 'getStory',
    deleteStory: 'deleteStory',
    downloadStoryFile: 'downloadStoryFile',
    getLiveState: 'getLiveState',
    setLiveMode: 'setLiveMode',
    setLiveSettings: 'setLiveSettings',
    setLiveOutputOpen: 'setLiveOutputOpen',
    setLiveBrowserOutputOpen: 'setLiveBrowserOutputOpen'
  },
  send: {
    updateWatchTime: 'updateWatchTime',
    loadSubtitle: 'loadSubtitle',
    menuStateChanged: 'menuStateChanged',
    publishLiveSnapshot: 'publishLiveSnapshot'
  },
  receive: {
    watchTime: 'watchTime',
    error: 'error',
    databaseInitError: 'databaseInitError',
    learningRecords: 'learningRecords',
    subtitleLoaded: 'subtitleLoaded',
    videoSelectedFromMenu: 'videoSelectedFromMenu',
    openApiKeySettings: 'openApiKeySettings',
    menuCommand: 'menuCommand',
    updateAvailable: 'update-available',
    updateDownloaded: 'update-downloaded',
    watchTimeUpdated: 'watchTimeUpdated',
    learningRecordDeleted: 'learningRecordDeleted',
    learningStats: 'learningStats',
    databaseStatus: 'databaseStatus',
    aiStream: 'ai-stream',
    asrProgress: 'asr-progress',
    conversionProgress: 'conversion-progress',
    conversionComplete: 'conversion-complete',
    liveStateChanged: 'liveStateChanged'
  }
} as const;

const createUnavailableError = () => new Error('Electron API不可用');

const normalizeSelectVideoResult = (rawResult: SelectVideoRawResult | null | undefined): SelectVideoResult => {
  if (!rawResult || typeof rawResult !== 'object') {
    console.warn('selectVideo 返回结构异常，已兜底:', rawResult);
    return { success: false, path: null, error: '返回结构异常' };
  }

  if (rawResult.success === true) {
    if (typeof rawResult.path === 'string' && rawResult.path.length > 0) {
      return { success: true, path: rawResult.path, error: null };
    }
    console.warn('selectVideo 返回缺少路径，已兜底:', rawResult);
    return { success: false, path: null, error: '返回缺少路径' };
  }

  if (rawResult.canceled) {
    return { success: false, path: null, error: '用户取消选择' };
  }

  if (typeof rawResult.path === 'string' && rawResult.path.length > 0) {
    console.warn('selectVideo 返回缺少 success 字段，已兼容:', rawResult);
    return { success: true, path: rawResult.path, error: null };
  }

  if (typeof rawResult.error === 'string' && rawResult.error.length > 0) {
    return { success: false, path: null, error: rawResult.error };
  }

  console.warn('selectVideo 返回未知结构，已兜底:', rawResult);
  return { success: false, path: null, error: '未知错误' };
};

const invoke = async <T = unknown>(channel: string, ...args: unknown[]): Promise<T> => {
  const api = getElectronAPI();
  if (!api?.invoke) {
    throw createUnavailableError();
  }
  return (await api.invoke(channel, ...args)) as T;
};

const send = (channel: string, ...args: unknown[]): void => {
  const api = getElectronAPI();
  if (!api?.send) {
    console.error('Electron API不可用，无法发送IPC消息');
    return;
  }
  api.send(channel, ...args);
};

const on = (channel: string, listener: IpcListener): (() => void) => {
  const api = getElectronAPI();
  if (!api?.on) {
    console.error('Electron API不可用，无法监听IPC事件');
    return () => {};
  }
  return api.on(channel, listener);
};

const removeAllListeners = (channel: string): void => {
  const api = getElectronAPI();
  if (!api?.removeAllListeners) {
    return;
  }
  api.removeAllListeners(channel);
};

export interface IpcClient {
  isAvailable: () => boolean;

  onVideoSelectedFromMenu: (listener: IpcListener) => () => void;
  onSubtitleLoaded: (listener: IpcListener) => () => void;
  onOpenApiKeySettings: (listener: IpcListener) => () => void;
  onMenuCommand: (listener: (command: MenuCommand) => void) => () => void;
  setMenuState: (state: MenuState) => void;
  onAiStream: (listener: IpcListener) => () => void;
  onAsrProgress: (listener: (payload: AsrProgressPayload) => void) => () => void;
  onConversionProgress: (listener: IpcListener) => () => void;
  onConversionComplete: (listener: IpcListener) => () => void;
  removeAllListeners: (channel: string) => void;

  getLiveState: () => Promise<LiveStateResult>;
  setLiveMode: (mode: LiveMode) => Promise<LiveStateResult>;
  setLiveSettings: (settings: Partial<LiveSettings>) => Promise<LiveStateResult>;
  setLiveOutputOpen: (open: boolean) => Promise<LiveStateResult>;
  setLiveBrowserOutputOpen: (open: boolean) => Promise<LiveStateResult>;
  publishLiveSnapshot: (snapshot: LiveSnapshot) => void;
  onLiveState: (listener: (state: LiveState) => void) => () => void;

  selectVideo: () => Promise<SelectVideoResult>;
  selectSubtitle: (videoPath: string) => Promise<SelectSubtitleResult>;
  extractFrame: (videoPath: string, timestamp: number) => Promise<ExtractFrameResult>;
  getWatchTime: (videoId: string) => Promise<WatchTime>;
  updateWatchTime: (watchTimeData: WatchTimeUpdate) => void;
  recordPlayback: (events: PlaybackEvent[]) => Promise<PlaybackResult>;
  flushPlayback: (events: PlaybackEvent[]) => PlaybackResult;
  getRecentVideos: () => Promise<RecentVideo[]>;
  relocateVideoProgress: (oldPath: string, newPath: string) => Promise<RelocateVideoResult>;
  findMatchingSubtitle: (videoPath: string) => Promise<string | null>;
  loadSubtitle: (subtitlePath: string, videoPath?: string | null) => void;
  checkFileExists: (filePath: string) => Promise<boolean>;

  performAIRequest: (requestData: unknown, apiUrl: string) => Promise<PerformAIRequestResult>;
  performAIStream: (requestData: unknown, apiUrl: string) => Promise<{ success?: boolean; requestId?: string; error?: string }>;
  abortAIStream: (requestId: string) => Promise<AbortAIStreamResult>;
  transcribeVideo: (payload: TranscribeVideoPayload) => Promise<TranscribeVideoResult>;
  abortTranscribe: (requestId: string) => Promise<AbortTranscribeResult>;

  getApiKey: () => Promise<ApiKeyResult | null>;
  saveApiKey: (payload: SaveApiKeyPayload) => Promise<SaveApiKeyResult>;

  exportLearningTodayPdf: (payload: ExportPdfPayload) => Promise<ExportPdfResult>;

  getVideoServerPort: () => Promise<number | null>;
  getVideoHttpUrl: (videoPath: string) => Promise<string>;
  prepareVideo: (filePath: string) => Promise<PrepareVideoResult>;
  releaseVideoCache: (leaseId: string) => Promise<{ success?: boolean; error?: string }>;
  cleanupVideoCache: () => Promise<{ success?: boolean; error?: string }>;

  lookupWord: (word: string) => Promise<unknown>;
  getDictionaryStatus: () => Promise<DictionaryStatus>;
  selectDictionaryFile: () => Promise<SelectDictionaryResult>;

  saveStudyPlan: (data: SaveStudyPlanPayload) => Promise<SaveStudyPlanResult>;
  getCurrentStudyPlan: () => Promise<StudyPlanRow | null>;
  updatePlanProgress: (progress: UpdatePlanProgressPayload) => Promise<UpdatePlanProgressResult>;

  createHighlight: (data: CreateHighlightInput) => Promise<CreateHighlightResult>;
  getHighlights: (options: GetHighlightsOptions) => Promise<Highlight[] | { error: string }>;
  getHighlight: (options: { id: string }) => Promise<Highlight | { error: string }>;
  findHighlight: (options: { videoPath: string; text: string }) => Promise<Highlight | null | { error: string }>;
  getExplanationCache: (options: GetExplanationCachePayload) => Promise<CachedExplanation | null | { error: string }>;
  saveExplanationCache: (options: SaveExplanationCachePayload) => Promise<SaveExplanationCacheResult>;
  updateHighlight: (options: { id: string } & Partial<Highlight>) => Promise<{ success?: boolean; error?: string }>;
  deleteHighlight: (options: { id: string }) => Promise<{ success?: boolean; error?: string }>;
  extractSentenceAudio: (range: ExtractSentenceAudioInput) => Promise<ExtractSentenceAudioResult>;
  saveSentence: (clip: SentenceClip) => Promise<SaveSentenceResult>;
  getSavedSentences: () => Promise<SavedSentencesResult>;
  readSentenceAudio: (id: string) => Promise<SentenceAudioResult>;
  saveDictationAttempt: (attempt: DictationRecord) => Promise<{ success: boolean; error?: string }>;
  getDueHighlights: (options: GetDueHighlightsOptions) => Promise<Highlight[] | { error: string }>;
  submitReview: (options: SubmitReviewOptions) => Promise<SubmitReviewResult>;
  getHighlightsStats: () => Promise<HighlightsStats>;
  getHighlightsDailyCount: (options: { days?: number }) => Promise<HighlightDailyCount[] | { error: string }>;
  getDailyLearningStats: (options: DailyLearningStatsOptions) => Promise<DailyLearningStat[] | { error: string }>;
  getTodayHighlights: () => Promise<Highlight[] | { error: string }>;
  getHighlightsByDate: (date: string) => Promise<Highlight[] | { error: string }>;

  // 故事 / TTS
  generateTTS: (payload: GenerateTTSPayload) => Promise<GenerateTTSResult>;
  readAudioFile: (filePath: string) => Promise<ReadAudioFileResult>;
  saveStory: (payload: SaveStoryPayload) => Promise<SaveStoryResult>;
  updateStoryAudio: (payload: UpdateStoryAudioPayload) => Promise<{ success?: boolean; error?: string }>;
  getStories: (params?: { limit?: number; offset?: number }) => Promise<StoryRow[] | { error: string }>;
  getStory: (params: { id: number }) => Promise<StoryRow | null | { error: string }>;
  deleteStory: (params: { id: number }) => Promise<{ success?: boolean; error?: string }>;
  downloadStoryFile: (payload: DownloadStoryFilePayload) => Promise<DownloadStoryFileResult>;
}

export const ipcClient: IpcClient = {
  isAvailable: () => isElectronAvailable(),
  onVideoSelectedFromMenu: (listener) => on(IPC_CHANNELS.receive.videoSelectedFromMenu, listener),
  onSubtitleLoaded: (listener) => on(IPC_CHANNELS.receive.subtitleLoaded, listener),
  onOpenApiKeySettings: (listener) => on(IPC_CHANNELS.receive.openApiKeySettings, listener),
  onMenuCommand: (listener) => on(IPC_CHANNELS.receive.menuCommand, (command) => listener(command as MenuCommand)),
  setMenuState: (state) => send(IPC_CHANNELS.send.menuStateChanged, state),
  onAiStream: (listener) => on(IPC_CHANNELS.receive.aiStream, listener),
  onAsrProgress: (listener) => on(IPC_CHANNELS.receive.asrProgress, (payload) => listener(payload as AsrProgressPayload)),
  onConversionProgress: (listener) => on(IPC_CHANNELS.receive.conversionProgress, listener),
  onConversionComplete: (listener) => on(IPC_CHANNELS.receive.conversionComplete, listener),
  removeAllListeners: (channel) => removeAllListeners(channel),
  getLiveState: () => invoke(IPC_CHANNELS.invoke.getLiveState),
  setLiveMode: (mode) => invoke(IPC_CHANNELS.invoke.setLiveMode, mode),
  setLiveSettings: (settings) => invoke(IPC_CHANNELS.invoke.setLiveSettings, settings),
  setLiveOutputOpen: (open) => invoke(IPC_CHANNELS.invoke.setLiveOutputOpen, open),
  setLiveBrowserOutputOpen: (open) => invoke(IPC_CHANNELS.invoke.setLiveBrowserOutputOpen, open),
  publishLiveSnapshot: (snapshot) => getElectronAPI().publishLiveSnapshot(snapshot),
  onLiveState: (listener) => on(IPC_CHANNELS.receive.liveStateChanged, (state) => listener(state as LiveState)),

  selectVideo: async () => {
    const result = await invoke<SelectVideoRawResult>(IPC_CHANNELS.invoke.selectVideo);
    return normalizeSelectVideoResult(result);
  },
  selectSubtitle: (videoPath) => invoke(IPC_CHANNELS.invoke.selectSubtitle, { videoPath }),
  extractFrame: (videoPath, timestamp) => invoke(IPC_CHANNELS.invoke.extractFrame, { videoPath, timestamp }),
  getWatchTime: (videoId) => {
    const api = getElectronAPI() as ElectronAPI;
    if (api.getWatchTime) {
      return api.getWatchTime(videoId);
    }
    return invoke(IPC_CHANNELS.invoke.getWatchTime, { videoId });
  },
  updateWatchTime: (watchTimeData) => send(IPC_CHANNELS.send.updateWatchTime, watchTimeData),
  recordPlayback: (events) => getElectronAPI().recordPlayback(events),
  flushPlayback: (events) => getElectronAPI().flushPlayback(events),
  getRecentVideos: () => invoke(IPC_CHANNELS.invoke.getRecentVideos),
  relocateVideoProgress: (oldPath, newPath) => invoke(IPC_CHANNELS.invoke.relocateVideoProgress, { oldPath, newPath }),
  findMatchingSubtitle: (videoPath) => invoke(IPC_CHANNELS.invoke.findMatchingSubtitle, videoPath),
  loadSubtitle: (subtitlePath, videoPath) => send(IPC_CHANNELS.send.loadSubtitle, { subtitlePath, videoPath }),
  checkFileExists: (filePath) => invoke(IPC_CHANNELS.invoke.checkFileExists, filePath),

  performAIRequest: (requestData, apiUrl) =>
    invoke(IPC_CHANNELS.invoke.performAIRequest, { requestData, apiUrl }),
  performAIStream: (requestData, apiUrl) =>
    invoke(IPC_CHANNELS.invoke.performAIStream, { requestData, apiUrl }),
  abortAIStream: (requestId) => invoke(IPC_CHANNELS.invoke.abortAIStream, { requestId }),
  transcribeVideo: (payload) => invoke(IPC_CHANNELS.invoke.transcribeVideo, payload),
  abortTranscribe: (requestId) => invoke(IPC_CHANNELS.invoke.abortTranscribe, { requestId }),

  getApiKey: () => {
    const api = getElectronAPI();
    if (!api?.getApiKey) {
      throw createUnavailableError();
    }
    return api.getApiKey();
  },
  saveApiKey: (payload) => invoke(IPC_CHANNELS.invoke.saveApiKey, payload),

  exportLearningTodayPdf: (payload) => invoke(IPC_CHANNELS.invoke.exportLearningTodayPdf, payload),

  getVideoServerPort: () => {
    const api = getElectronAPI() as ElectronAPI;
    if (api.getVideoServerPort) {
      return api.getVideoServerPort();
    }
    return invoke(IPC_CHANNELS.invoke.getVideoServerPort);
  },
  getVideoHttpUrl: (videoPath) => {
    const api = getElectronAPI();
    if (!api?.getVideoHttpUrl) {
      return Promise.reject(createUnavailableError());
    }
    return api.getVideoHttpUrl(videoPath);
  },
  prepareVideo: (filePath) => invoke(IPC_CHANNELS.invoke.prepareVideo, filePath),
  releaseVideoCache: (leaseId) => getElectronAPI().releaseVideoCache(leaseId),
  cleanupVideoCache: () => invoke(IPC_CHANNELS.invoke.cleanupVideoCache),

  lookupWord: (word) => invoke(IPC_CHANNELS.invoke.lookupWord, word),
  getDictionaryStatus: () => invoke(IPC_CHANNELS.invoke.getDictionaryStatus),
  selectDictionaryFile: () => invoke(IPC_CHANNELS.invoke.selectDictionaryFile),

  saveStudyPlan: (data) => invoke(IPC_CHANNELS.invoke.saveStudyPlan, data),
  getCurrentStudyPlan: () => invoke(IPC_CHANNELS.invoke.getCurrentStudyPlan),
  updatePlanProgress: (progress) => invoke(IPC_CHANNELS.invoke.updatePlanProgress, progress),

  createHighlight: (data) => invoke(IPC_CHANNELS.invoke.createHighlight, data),
  getHighlights: (options) => invoke(IPC_CHANNELS.invoke.getHighlights, options),
  getHighlight: (options) => invoke(IPC_CHANNELS.invoke.getHighlight, options),
  findHighlight: (options) => invoke(IPC_CHANNELS.invoke.findHighlight, options),
  getExplanationCache: (options) => invoke(IPC_CHANNELS.invoke.getExplanationCache, options),
  saveExplanationCache: (options) => invoke(IPC_CHANNELS.invoke.saveExplanationCache, options),
  updateHighlight: (options) => invoke(IPC_CHANNELS.invoke.updateHighlight, options),
  deleteHighlight: (options) => invoke(IPC_CHANNELS.invoke.deleteHighlight, options),
  extractSentenceAudio: (range) => invoke(IPC_CHANNELS.invoke.extractSentenceAudio, range),
  saveSentence: (clip) => invoke(IPC_CHANNELS.invoke.saveSentence, clip),
  getSavedSentences: () => invoke(IPC_CHANNELS.invoke.getSavedSentences),
  readSentenceAudio: (id) => invoke(IPC_CHANNELS.invoke.readSentenceAudio, { id }),
  saveDictationAttempt: (attempt) => invoke(IPC_CHANNELS.invoke.saveDictationAttempt, attempt),
  getDueHighlights: (options) => invoke(IPC_CHANNELS.invoke.getDueHighlights, options),
  submitReview: (options) => invoke(IPC_CHANNELS.invoke.submitReview, options),
  getHighlightsStats: () => invoke(IPC_CHANNELS.invoke.getHighlightsStats),
  getHighlightsDailyCount: (options) => invoke(IPC_CHANNELS.invoke.getHighlightsDailyCount, options),
  getDailyLearningStats: (options) => invoke(IPC_CHANNELS.invoke.getDailyLearningStats, options),
  getTodayHighlights: () => invoke(IPC_CHANNELS.invoke.getTodayHighlights),
  getHighlightsByDate: (date) => invoke(IPC_CHANNELS.invoke.getHighlightsByDate, { date }),

  generateTTS: (payload) => invoke(IPC_CHANNELS.invoke.generateTTS, payload),
  readAudioFile: (filePath) => invoke(IPC_CHANNELS.invoke.readAudioFile, filePath),
  saveStory: (payload) => invoke(IPC_CHANNELS.invoke.saveStory, payload),
  updateStoryAudio: (payload) => invoke(IPC_CHANNELS.invoke.updateStoryAudio, payload),
  getStories: (params) => invoke(IPC_CHANNELS.invoke.getStories, params || {}),
  getStory: (params) => invoke(IPC_CHANNELS.invoke.getStory, params),
  deleteStory: (params) => invoke(IPC_CHANNELS.invoke.deleteStory, params),
  downloadStoryFile: (payload) => invoke(IPC_CHANNELS.invoke.downloadStoryFile, payload)
};

export default ipcClient;
