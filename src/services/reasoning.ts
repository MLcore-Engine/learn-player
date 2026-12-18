/**
 * StepFun reasoning-effort helpers.
 *
 * Measured on 2026-12-17 against the standard API channel with a real key:
 * | task                | step-3.5-flash            | step-5 (effort=low) |
 * |---------------------|---------------------------|---------------------|
 * | word explanation    | first content 8.4s        | first content 0.67s |
 * | 7-day plan JSON     | 34.5s, 3290 output tokens | 2.3s, 286 tokens    |
 * | story JSON          | 40.9s, 3998 output tokens | 3.2s, 307 tokens    |
 *
 * Reasoning tokens are billed and also consume `max_tokens`, so the default is
 * `low`: it keeps interactive lookups fast and leaves headroom for the answer.
 */

export type ReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const DEFAULT_REASONING_EFFORT: ReasoningEffort = 'low';

/** Models that accept `reasoning_effort` on Chat Completions. */
const REASONING_MODELS = new Set([
  'step-5',
  'step-5-preview',
  'step-3.7-flash',
  'step-3.5-flash',
  'step-3.5-flash-2603'
]);

/** `low` is accepted by every model in REASONING_MODELS. */
const SUPPORTED_EFFORTS: Record<string, ReasoningEffort[]> = {
  'step-5': ['low', 'medium', 'high', 'xhigh', 'max'],
  'step-5-preview': ['low', 'medium', 'high'],
  'step-3.7-flash': ['low', 'medium', 'high'],
  'step-3.5-flash': ['low', 'high'],
  'step-3.5-flash-2603': ['low', 'high']
};

const isStepFunUrl = (apiUrl: string): boolean => {
  if (!apiUrl) return false;
  try {
    return /(^|\.)stepfun\.com$/.test(new URL(apiUrl).hostname);
  } catch {
    return apiUrl.includes('stepfun.com');
  }
};

/**
 * Returns the `reasoning_effort` value to send, or `undefined` when the field
 * must be omitted (non-StepFun endpoint, or a model that does not support it —
 * sending an unknown field to a custom gateway can fail the whole request).
 */
export const resolveReasoningEffort = (
  model: string,
  apiUrl: string,
  requested?: string
): ReasoningEffort | undefined => {
  if (!model || !REASONING_MODELS.has(model) || !isStepFunUrl(apiUrl)) return undefined;
  const supported = SUPPORTED_EFFORTS[model] || ['low'];
  const candidate = (requested || DEFAULT_REASONING_EFFORT) as ReasoningEffort;
  return supported.includes(candidate) ? candidate : supported[0];
};

/** Adds `reasoning_effort` to a request body only when it is safe to send. */
export const withReasoningEffort = <T extends Record<string, unknown>>(
  requestData: T,
  model: string,
  apiUrl: string,
  requested?: string
): T & { reasoning_effort?: ReasoningEffort } => {
  const effort = resolveReasoningEffort(model, apiUrl, requested);
  return effort ? { ...requestData, reasoning_effort: effort } : requestData;
};
