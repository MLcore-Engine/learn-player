import type { SubtitleCue } from '../hooks/useSubtitle';

export type SubtitleLanguageMode = 'english' | 'bilingual';

const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const CJK_CHAR_GLOBAL = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const CJK_PUNCTUATION = /[，。！？；：、（）【】《》“”‘’…—～]/g;
const ENGLISH_WORD = /[A-Za-z]/;

/** Remove Chinese/Japanese text while keeping English words from mixed lines. */
export function toEnglishSubtitleText(text: string): string {
  return text
    .split(/\r?\n/)
    .map(line => {
      const trimmed = line.trim();
      if (!CJK_CHAR.test(trimmed)) return trimmed;
      return trimmed
        .replace(CJK_CHAR_GLOBAL, '')
        .replace(CJK_PUNCTUATION, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
    })
    .filter(line => ENGLISH_WORD.test(line))
    .join('\n')
    .trim();
}

/**
 * English-only mode hides Chinese lines and Chinese-only cues. The raw cues stay
 * untouched so switching back to bilingual mode restores the original file.
 */
export function applySubtitleLanguageMode(
  cues: readonly SubtitleCue[],
  mode: SubtitleLanguageMode
): SubtitleCue[] {
  if (mode === 'bilingual') return [...cues];
  return cues.flatMap(cue => {
    const text = toEnglishSubtitleText(cue.text);
    return text ? [{ ...cue, text }] : [];
  });
}
