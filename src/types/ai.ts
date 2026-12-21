/**
 * AI 服务相关类型。
 * 对应 src/services/aiService.ts 的 getExplanation / streamExplanation 接口。
 */
import type { Highlight, Language } from './highlight';

/** AI 配置解析结果 */
export interface AiConfig {
  apiKey: string;
  apiUrl: string;
  model: string;
}

/** Bump whenever prompt wording or few-shot context rules change. */
export const EXPLANATION_PROMPT_VERSION = 'context-v1' as const;

export type ExplanationOrigin = 'ai' | 'dictionary';
export type ExplanationLookupKind = 'word' | 'sentence';
export type ExplanationLookupMode = ExplanationLookupKind | 'auto';

/** Selected text is sent separately; these cues are disambiguation data only. */
export interface ExplanationContext {
  sentence: string;
  before: string;
  after: string;
}

export interface ExplanationCacheIdentity {
  context: ExplanationContext;
  language: Language;
  model: string;
  promptVersion: string;
  origin: ExplanationOrigin;
  lookupKind: ExplanationLookupKind;
}

/** 解释请求的附加上下文 */
export interface ExplanationOptions {
  language?: Language;
  videoPath?: string;
  currentTime?: number | null;
  context?: ExplanationContext;
  lookupKind?: ExplanationLookupMode;
}

export interface GetExplanationCachePayload extends ExplanationCacheIdentity {
  videoPath: string;
  text: string;
}

export interface SaveExplanationCachePayload extends GetExplanationCachePayload {
  explanation: string;
  startTime?: number | null;
  videoTitle?: string | null;
  recordLearning?: boolean;
}

export interface CachedExplanation {
  cacheKey: string;
  explanation: string;
}

export interface SaveExplanationCacheResult {
  success?: true;
  cacheKey?: string;
  highlight?: Highlight;
  error?: string;
}

/** 流式解释的 handler 回调 */
export interface StreamHandlers {
  onDelta?: (piece: string, full: string) => void;
  onDone?: (fullText: string, meta?: unknown) => void;
  onError?: (error: unknown) => void;
}

/** 保存 AI 查询的 payload —— 历史遗留，ai_queries 表已废弃但形态保留 */
export interface SaveAiQueryPayload {
  query: string;
  explanation: string;
  timestamp: string;
}
