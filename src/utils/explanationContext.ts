import type { SubtitleCue } from '../hooks/useSubtitle';
import { findSubtitleAtTime } from './subtitleTiming';
import type {
  ExplanationContext,
  ExplanationLookupKind,
  ExplanationLookupMode
} from '../types/ai';

const normalizeWhitespace = (value: string): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

export const canonicalizeExplanationContext = (context: ExplanationContext): ExplanationContext => ({
  sentence: normalizeWhitespace(context.sentence || ''),
  before: normalizeWhitespace(context.before || ''),
  after: normalizeWhitespace(context.after || '')
});

export const emptyExplanationContext = (): ExplanationContext => ({
  sentence: '',
  before: '',
  after: ''
});

/** Immediate previous/current/next cues are enough to disambiguate the occurrence. */
export function buildExplanationContext(cues: SubtitleCue[], time: number | null): ExplanationContext {
  if (time === null || !Number.isFinite(time) || time < 0) return emptyExplanationContext();
  const current = findSubtitleAtTime(cues, time);
  if (!current) return emptyExplanationContext();
  const index = cues.indexOf(current);
  return {
    sentence: normalizeWhitespace(current.text),
    before: index > 0 ? normalizeWhitespace(cues[index - 1].text) : '',
    after: index >= 0 && index + 1 < cues.length ? normalizeWhitespace(cues[index + 1].text) : ''
  };
}

export function isSentenceInput(text: string): boolean {
  if (!text || typeof text !== 'string') return false;
  const trimmed = text.trim();
  const hasSpaces = trimmed.includes(' ');
  const hasPunctuation = /[.!?]/.test(trimmed);
  const wordCount = trimmed.split(/\s+/).filter(word => word.length > 0).length;
  return (hasSpaces || hasPunctuation) && wordCount >= 2;
}

/**
 * A selection inside a cue is a word/phrase lookup even when it contains
 * spaces (for example "take off"). A full cue keeps sentence-analysis prompts.
 */
export function resolveExplanationLookupKind(
  text: string,
  context: ExplanationContext,
  mode: ExplanationLookupMode = 'auto'
): ExplanationLookupKind {
  if (mode !== 'auto') return mode;
  const normalizedText = normalizeWhitespace(text);
  const sentence = normalizeWhitespace(context.sentence);
  if (sentence) return normalizedText === sentence ? 'sentence' : 'word';
  return isSentenceInput(normalizedText) ? 'sentence' : 'word';
}

/** JSON keeps selected text and untrusted cue text in distinct data fields. */
export function buildExplanationPrompt(
  text: string,
  context: ExplanationContext,
  lookupKind: ExplanationLookupKind
): string {
  const canonicalContext = canonicalizeExplanationContext(context);
  return JSON.stringify({
    task: lookupKind === 'word' ? 'explain_word_or_phrase' : 'explain_sentence',
    selected_text: normalizeWhitespace(text),
    context: {
      current_sentence: canonicalContext.sentence,
      previous_cue: canonicalContext.before,
      next_cue: canonicalContext.after
    }
  }, null, 2);
}
