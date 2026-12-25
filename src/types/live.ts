export type LiveMode = 'desktop' | 'portrait';

export type LiveFeature = 'overview' | 'explain' | 'transcript' | 'sentence' | 'review' | 'stats' | 'plan' | 'summary';

export type LiveSentenceLoopMode = 'off' | 'ab' | 'sentence';

export interface LiveReviewCard {
  question: string;
  answer: string;
  revealed: boolean;
  ratingLabels?: string[];
  nextReview?: string | null;
  interval?: number;
  repetitions?: number;
}
export interface LiveStoryCard { title: string; english: string; translation: string; blind: boolean }

export interface LiveShowcase {
  feature: LiveFeature;
  transcript: Array<{ time: number; text: string; current: boolean }>;
  sentence: {
    text: string;
    start: number;
    end: number;
    saved: boolean;
    loopMode?: LiveSentenceLoopMode;
    loopCount?: number;
    loopsDone?: number;
    autoPause?: boolean;
  } | null;
  review: { total: number; due: number; mastered: number; today: number; streak: number } | null;
  plan: {
    days: number;
    progress: number;
    goal: string;
    completedDates?: string[];
    todayChecked?: boolean;
    dailyFocus?: string[];
    recommendations?: string[];
    dueCount?: number;
  } | null;
  records: string[];
  reviewCard?: LiveReviewCard | null;
  story?: LiveStoryCard | null;
}

export const EMPTY_LIVE_SHOWCASE: LiveShowcase = {
  feature: 'overview', transcript: [], sentence: null, review: null, plan: null, records: []
};

export interface LiveSettings {
  safeMargins: boolean;
  showTranslation: boolean;
  showStats: boolean;
  reserveCamera: boolean;
  /** Persisted camera-safe layout; reserveCamera stays as a compatibility switch. */
  cameraLayout: 'off' | 'reserve' | 'pip';
  privacy: boolean;
}

export const DEFAULT_LIVE_SETTINGS: LiveSettings = {
  safeMargins: true,
  showTranslation: true,
  showStats: true,
  reserveCamera: false,
  cameraLayout: 'off',
  privacy: false
};

export interface LiveState {
  mode: LiveMode;
  settings: LiveSettings;
  outputOpen: boolean;
  browserOutputOpen?: boolean;
  /** Capability-scoped loopback URL, returned only to the trusted host renderer. */
  browserOutputUrl?: string | null;
}

export const DEFAULT_LIVE_STATE: LiveState = {
  mode: 'desktop', settings: DEFAULT_LIVE_SETTINGS, outputOpen: false,
  browserOutputOpen: false, browserOutputUrl: null
};

export interface LiveStateResult {
  success: boolean;
  state: LiveState;
  error?: string;
}

/** Public presentation data only; mediaUrl is a scoped loopback playback URL. */
export interface LiveSnapshot {
  mediaUrl: string | null;
  position: number;
  duration: number;
  playing: boolean;
  rate: number;
  observedAt: number;
  /** Incremented on host seeks; distinct from ordinary drift. */
  seekRevision?: number;
  english: string;
  translation: string;
  selectedText: string;
  explanation: string;
  explaining: boolean;
  todaySeconds: number;
  totalSeconds: number;
  todayLearned: number | null;
  hidden: boolean;
  settings: LiveSettings;
  showcase?: LiveShowcase;
}

export const EMPTY_LIVE_SNAPSHOT: LiveSnapshot = {
  mediaUrl: null, position: 0, duration: 0, playing: false, rate: 1, observedAt: 0,
  english: '', translation: '', selectedText: '', explanation: '', explaining: false,
  todaySeconds: 0, totalSeconds: 0, todayLearned: null, hidden: false, settings: DEFAULT_LIVE_SETTINGS
};

export interface LiveOutputAPI {
  onSnapshot: (listener: (snapshot: LiveSnapshot | null) => void) => () => void;
  ready: () => void;
}
