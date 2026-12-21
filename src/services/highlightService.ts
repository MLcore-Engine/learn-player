/**
 * highlightService.ts - 统一高亮与讲解缓存服务
 * 封装 highlights 学习记录及独立 explanation_cache 的 IPC 调用
 */
import { ipcClient } from './ipcClient';
import type {
  CachedExplanation,
  ExplanationCacheIdentity,
  SaveExplanationCachePayload,
  SaveExplanationCacheResult
} from '../types/ai';
import type {
  Highlight,
  CreateHighlightInput,
  CreateHighlightResult,
  GetHighlightsOptions,
  GetDueHighlightsOptions,
  SubmitReviewResult,
  ReviewQuality
} from '../types/highlight';

type ErrorResult = { error: string };
type HighlightListResult = Highlight[] | ErrorResult;
type HighlightResult = Highlight | ErrorResult;

export async function createHighlight(
  highlightData: CreateHighlightInput
): Promise<CreateHighlightResult> {
  try {
    return await ipcClient.createHighlight(highlightData);
  } catch (error) {
    console.error('createHighlight error:', error);
    return { error: (error as Error).message };
  }
}

export async function getHighlights({
  videoPath,
  status,
  limit = 50,
  offset = 0
}: GetHighlightsOptions = {}): Promise<HighlightListResult> {
  try {
    return await ipcClient.getHighlights({ videoPath, status, limit, offset });
  } catch (error) {
    console.error('getHighlights error:', error);
    return { error: (error as Error).message };
  }
}

export async function getHighlight(id: string): Promise<HighlightResult> {
  try {
    return await ipcClient.getHighlight({ id });
  } catch (error) {
    console.error('getHighlight error:', error);
    return { error: (error as Error).message };
  }
}

/**
 * Only the context/language/model/prompt/origin cache is safe to reuse.
 * Legacy highlights remain readable learning records but are never an implicit
 * AI cache: their explanation may be another language, sense, or dictionary text.
 */
export async function findCachedExplanation(
  videoPath: string,
  text: string,
  identity: ExplanationCacheIdentity
): Promise<string | null> {
  if (!text || !text.trim()) return null;
  try {
    const result: CachedExplanation | null | { error: string } = await ipcClient.getExplanationCache({
      videoPath: videoPath || '',
      text,
      ...identity
    });
    if (!result || 'error' in result) return null;
    return result.explanation && result.explanation.trim() ? result.explanation : null;
  } catch (error) {
    console.error('findCachedExplanation error:', error);
    return null;
  }
}

/** Atomically stores the variant and records one canonical learning query. */
export async function saveExplanationCache(
  payload: SaveExplanationCachePayload
): Promise<SaveExplanationCacheResult> {
  try {
    return await ipcClient.saveExplanationCache(payload);
  } catch (error) {
    console.error('saveExplanationCache error:', error);
    return { error: (error as Error).message };
  }
}

export interface UpdateHighlightInput extends Partial<Highlight> {
  id: string;
}

export async function updateHighlight({
  id,
  ...fields
}: UpdateHighlightInput): Promise<{ success?: boolean; error?: string }> {
  try {
    return await ipcClient.updateHighlight({ id, ...fields });
  } catch (error) {
    console.error('updateHighlight error:', error);
    return { error: (error as Error).message };
  }
}

export async function deleteHighlight(id: string): Promise<{ success?: boolean; error?: string }> {
  try {
    return await ipcClient.deleteHighlight({ id });
  } catch (error) {
    console.error('deleteHighlight error:', error);
    return { error: (error as Error).message };
  }
}

export async function getDueHighlights({
  limit = 20,
  status,
  excludeStatus
}: GetDueHighlightsOptions = {}): Promise<HighlightListResult> {
  try {
    return await ipcClient.getDueHighlights({ limit, status, excludeStatus });
  } catch (error) {
    console.error('getDueHighlights error:', error);
    return { error: (error as Error).message };
  }
}

export async function submitReview(
  id: string,
  quality: ReviewQuality
): Promise<SubmitReviewResult> {
  try {
    return await ipcClient.submitReview({ id, quality });
  } catch (error) {
    console.error('submitReview error:', error);
    return { error: (error as Error).message };
  }
}
