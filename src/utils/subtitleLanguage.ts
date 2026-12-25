import type { SubtitleCue } from '../hooks/useSubtitle';
import {
  cleanSubtitleText,
  toEnglishSubtitleText,
  toTranslationSubtitleText
} from './bilingualSubtitle';

export type SubtitleLanguageMode = 'english' | 'bilingual';

export { toEnglishSubtitleText, toTranslationSubtitleText };

/**
 * English-only mode hides Chinese/Japanese translation tracks while retaining
 * English embedded in mixed lines. Bilingual mode cleans markup but preserves
 * the original line order and timing of every cue.
 */
export function applySubtitleLanguageMode(
  cues: readonly SubtitleCue[],
  mode: SubtitleLanguageMode
): SubtitleCue[] {
  if (mode === 'bilingual') {
    return cues.map(cue => ({ ...cue, text: cleanSubtitleText(cue.text) }));
  }
  return cues.flatMap(cue => {
    const text = toEnglishSubtitleText(cue.text);
    return text ? [{ ...cue, text }] : [];
  });
}
