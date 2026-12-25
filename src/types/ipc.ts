/**
 * ElectronAPI — renderer 侧通过 window.electronAPI 访问主进程能力。
 * 必须与 preload.js 里 contextBridge.exposeInMainWorld('electronAPI', {...}) 的字段**逐字对齐**。
 * 字段签名对应 main/ipc/index.js 的 ipcMain.handle / ipcMain.on 返回值。
 */
import type { DictationRecord } from './dictationRecord';
import type { LiveMode, LiveSettings, LiveSnapshot, LiveState, LiveStateResult } from './live';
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
  SubmitReviewResult,
  HighlightStatus
} from './highlight';
import type {
  StudyPlanRow,
  SaveStudyPlanPayload,
  SaveStudyPlanResult,
  UpdatePlanProgressPayload,
  UpdatePlanProgressResult
} from './plan';
import type { ExtractSentenceAudioInput, ExtractSentenceAudioResult, SentenceClip, SentenceAudioResult, SaveSentenceResult, SavedSentencesResult } from './sentence';
import type {
  CachedExplanation,
  GetExplanationCachePayload,
  SaveExplanationCachePayload,
  SaveExplanationCacheResult
} from './ai';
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
} from './story';

// ============ 基础 IPC 动词 ============

export type IpcInvoke = (channel: string, ...args: unknown[]) => Promise<unknown>;
export type IpcSend = (channel: string, ...args: unknown[]) => void;
export type IpcListener = (...args: unknown[]) => void;

export type IpcOn = (channel: string, listener: IpcListener) => () => void;
export type IpcRemoveListener = (channel: string, listener: IpcListener) => void;
export type IpcRemoveAllListeners = (channel: string) => void;

// ============ 具体方法返回类型 ============

export interface SelectVideoRawResult {
  success?: boolean;
  canceled?: boolean;
  path?: string;
  error?: string;
}

export interface SelectVideoResult {
  success: boolean;
  path: string | null;
  error: string | null;
}

export interface SelectSubtitleResult {
  success?: boolean;
  canceled?: boolean;
  path?: string;
  error?: string;
}

export interface ExtractFrameResult {
  success: boolean;
  dataUrl?: string;
  error?: string;
}

export interface WatchTime {
  totalTime: number;
  sessionTime: number;
  lastPosition: number;
}

export interface WatchTimeUpdate {
  videoId: string;
  deltaSeconds: number;
  currentPosition: number;
}

export interface PlaybackEvent {
  id: string;
  mediaType: 'video' | 'sentence' | 'review' | 'story';
  videoId?: string;
  startedAt: number;
  endedAt: number;
  currentPosition?: number;
}

export type PlaybackResult = ({ success: true } & WatchTime) | { success: false; error: string };

export interface RecentVideo {
  path: string;
  lastPosition: number;
  lastWatched: string;
  exists: boolean;
}

export type RelocateVideoResult = { success: true; lastPosition: number } | { success: false; error: string };

export interface SaveApiKeyPayload {
  apiKey?: string;
  modelUrl?: string;
  clearApiKey?: boolean;
}

export interface SaveApiKeyResult {
  success?: boolean;
  error?: string;
  warning?: string | null;
}

export type MenuCommand = 'openVideo' | 'loadSubtitle' | 'closeVideo'
  | 'togglePlayback' | 'seekBackward' | 'seekForward' | 'captureSentence'
  | 'setAPoint' | 'setBPoint' | 'toggleAutoPause' | 'exitListening';

export interface MenuState {
  hasVideo: boolean;
  isLoaded: boolean;
  settingsOpen: boolean;
  capturing: boolean;
}

/** getApiKey handler 只返回配置状态，绝不返回明文凭证。 */
export interface ApiKeyResult {
  success: boolean;
  hasApiKey?: boolean;
  modelUrl?: string;
  source?: { apiKey: string; modelUrl: string };
  credentialStorage?: 'safeStorage' | 'legacy' | 'env' | 'none';
  warning?: string | null;
  error?: string;
}

export interface PerformAIRequestResult {
  success: boolean;
  data?: unknown;
  error?: string;
}

export interface AbortAIStreamResult {
  success: boolean;
  error?: string;
}

export interface TranscribeVideoPayload {
  videoPath: string;
  requestId?: string;
  model?: string;
  language?: string;
  /** 起始秒数 */
  startTime?: number;
  /** 转写秒数；省略时从 startTime 到视频结尾 */
  duration?: number;
  /** 单句识别只消费本次返回的 cues，避免覆盖播放器的字幕。 */
  publishSubtitles?: boolean;
}

/** 与 loadSubtitle 归一化后的字幕结构一致，时间单位为秒。 */
export interface TranscribeCue {
  start: number;
  end: number;
  text: string;
}

export interface TranscribeVideoResult {
  success: boolean;
  cues?: TranscribeCue[];
  text?: string;
  cached?: boolean;
  model?: string;
  chunks?: number;
  canceled?: boolean;
  error?: string;
}

export interface AbortTranscribeResult {
  success: boolean;
  error?: string;
}

export interface AsrProgressPayload {
  requestId: string;
  phase: 'probe' | 'extract' | 'transcribe' | 'merge' | 'done' | 'error' | 'canceled';
  /** 当前分片索引，从 0 开始 */
  chunkIndex: number;
  totalChunks: number;
  percent: number;
  message?: string;
}

/** getDictionaryStatus 返回：本地 mdict 字典的可用性 */
export interface DictionaryStatus {
  exists: boolean;
  /** 当前生效的 .mdx 路径 */
  path: string;
  /** 是否是用户自选的路径（false = 用内置默认路径） */
  isCustom: boolean;
  /** 内置默认路径，用于 UI 提示用户把文件放哪 */
  defaultPath: string;
}

export interface SelectDictionaryResult {
  canceled?: boolean;
  success?: boolean;
  error?: string;
  exists?: boolean;
  path?: string;
  isCustom?: boolean;
}

export interface ExportPdfPayload {
  html: string;
  title: string;
  suggestedName: string;
}

export interface ExportPdfResult {
  success?: boolean;
  filePath?: string;
  canceled?: boolean;
  error?: string;
}

export type VideoPreparationStrategy = 'direct' | 'cached' | 'remux' | 'audio-only' | 'transcode';

export interface PrepareVideoResult {
  success?: boolean;
  path?: string;
  /** true 表示生成了 FFmpeg 缓存输出，false 表示原文件可直接播放 */
  converted?: boolean;
  strategy?: VideoPreparationStrategy;
  encoder?: string;
  cached?: boolean;
  /** 实际容器 MIME；直接播放时优先于扩展名猜测。 */
  mimeType?: string;
  cacheLeaseId?: string;
  error?: string;
}

// ============ 主 API 接口 ============

export interface ElectronAPI {
  // 通用 IPC 动词
  invoke: IpcInvoke;
  send: IpcSend;
  on: IpcOn;
  removeListener: IpcRemoveListener;
  removeAllListeners: IpcRemoveAllListeners;

  // 系统
  platform: NodeJS.Platform;

  // API Key
  saveApiKey: (payload: SaveApiKeyPayload) => Promise<SaveApiKeyResult>;
  getApiKey: () => Promise<ApiKeyResult | null>;

  // 文件/视频选择
  selectVideo: () => Promise<SelectVideoRawResult>;
  selectSubtitle: (videoPath: string) => Promise<SelectSubtitleResult>;
  extractFrame: (videoPath: string, timestamp: number) => Promise<ExtractFrameResult>;

  // 观看时长
  getWatchTime: (videoId: string) => Promise<WatchTime>;
  updateWatchTime: (watchTimeData: WatchTimeUpdate) => void;
  recordPlayback: (events: PlaybackEvent[]) => Promise<PlaybackResult>;
  flushPlayback: (events: PlaybackEvent[]) => PlaybackResult;
  getRecentVideos: () => Promise<RecentVideo[]>;
  relocateVideoProgress: (params: { oldPath: string; newPath: string }) => Promise<RelocateVideoResult>;
  findMatchingSubtitle: (videoPath: string) => Promise<string | null>;

  // AI 请求（主进程代理）
  performAIRequest: (
    requestData: unknown,
    apiUrl: string
  ) => Promise<PerformAIRequestResult>;
  performAIStream: (
    requestData: unknown,
    apiUrl: string
  ) => Promise<{ success?: boolean; requestId?: string; error?: string }>;
  // 可选是为了兼容 createFallbackElectronAPI 的旧对象字面量（preload.js 始终会提供）
  abortAIStream?: (requestId: string) => Promise<AbortAIStreamResult>;
  // 无字幕视频 ASR 转写（可选以兼容旧版 fallbackElectronAPI 对象）
  transcribeVideo?: (payload: TranscribeVideoPayload) => Promise<TranscribeVideoResult>;
  abortTranscribe?: (payload: { requestId: string }) => Promise<AbortTranscribeResult>;

  // 视频 HTTP 服务
  getVideoServerPort: () => Promise<number | null>;
  getVideoHttpUrl: (videoPath: string) => Promise<string>;
  prepareVideo: (filePath: string) => Promise<PrepareVideoResult>;
  releaseVideoCache: (leaseId: string) => Promise<{ success?: boolean; error?: string }>;
  cleanupVideoCache: () => Promise<{ success?: boolean; error?: string }>;
  checkFileExists: (filePath: string) => Promise<boolean>;

  // 字典
  lookupWord: (word: string) => Promise<unknown>;
  getDictionaryStatus: () => Promise<DictionaryStatus>;
  selectDictionaryFile: () => Promise<SelectDictionaryResult>;

  // PDF 导出
  'export-learning-today-pdf'?: (payload: ExportPdfPayload) => Promise<ExportPdfResult>;

  // 学习计划
  saveStudyPlan: (data: SaveStudyPlanPayload) => Promise<SaveStudyPlanResult>;
  getCurrentStudyPlan: () => Promise<StudyPlanRow | null>;
  updatePlanProgress: (progress: UpdatePlanProgressPayload) => Promise<UpdatePlanProgressResult>;

  // highlights CRUD
  createHighlight: (data: CreateHighlightInput) => Promise<CreateHighlightResult>;
  getHighlights: (params: GetHighlightsOptions) => Promise<Highlight[] | { error: string }>;
  getHighlight: (params: { id: string }) => Promise<Highlight | { error: string }>;
  findHighlight: (params: { videoPath: string; text: string }) => Promise<Highlight | null | { error: string }>;
  getExplanationCache: (params: GetExplanationCachePayload) => Promise<CachedExplanation | null | { error: string }>;
  saveExplanationCache: (params: SaveExplanationCachePayload) => Promise<SaveExplanationCacheResult>;
  updateHighlight: (params: { id: string } & Partial<Highlight>) => Promise<{ success?: boolean; error?: string }>;
  deleteHighlight: (params: { id: string }) => Promise<{ success?: boolean; error?: string }>;

  extractSentenceAudio: (range: ExtractSentenceAudioInput) => Promise<ExtractSentenceAudioResult>;
  saveSentence: (clip: SentenceClip) => Promise<SaveSentenceResult>;
  getSavedSentences: () => Promise<SavedSentencesResult>;
  readSentenceAudio: (params: { id: string }) => Promise<SentenceAudioResult>;
  saveDictationAttempt: (attempt: DictationRecord) => Promise<{ success: boolean; error?: string }>;

  // highlights SRS
  getDueHighlights: (params: GetDueHighlightsOptions) => Promise<Highlight[] | { error: string }>;
  submitReview: (params: SubmitReviewOptions) => Promise<SubmitReviewResult>;

  // highlights Stats
  getHighlightsStats: () => Promise<HighlightsStats>;
  getHighlightsDailyCount: (params: { days?: number }) => Promise<HighlightDailyCount[] | { error: string }>;
  getDailyLearningStats: (params: DailyLearningStatsOptions) => Promise<DailyLearningStat[] | { error: string }>;
  getTodayHighlights: () => Promise<Highlight[] | { error: string }>;
  getHighlightsByDate: (date: string) => Promise<Highlight[] | { error: string }>;

  // 直播模式：只暴露直播状态与公开快照，不暴露窗口控制/凭证。
  getLiveState: () => Promise<LiveStateResult>;
  setLiveMode: (mode: LiveMode) => Promise<LiveStateResult>;
  setLiveSettings: (settings: Partial<LiveSettings>) => Promise<LiveStateResult>;
  setLiveOutputOpen: (open: boolean) => Promise<LiveStateResult>;
  setLiveBrowserOutputOpen: (open: boolean) => Promise<LiveStateResult>;
  publishLiveSnapshot: (snapshot: LiveSnapshot) => void;
  onLiveState: (listener: (state: LiveState) => void) => () => void;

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

// ============ 对 HighlightStatus 的兼容重导出，防止循环依赖 ============
export type { HighlightStatus };
