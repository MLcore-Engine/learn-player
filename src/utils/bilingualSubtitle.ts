const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_CHAR_GLOBAL = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const CJK_PUNCTUATION_GLOBAL = /[，。！？；：、（）【】《》“”‘’…—～]/g;
const LATIN_CHAR = /\p{Script=Latin}/u;
const LATIN_WORD_GLOBAL = /\p{Script=Latin}+(?:['’-]\p{Script=Latin}+)*[.,!?;:]*/gu;
const ASS_OVERRIDE_BLOCK = /\{(?=[^{}\r\n]*\\)[^{}\r\n]*\}/g;
const HORIZONTAL_SPACE = /[ \t\f\v\u00a0\u3000]+/g;
const WEAK_EDGE_PUNCTUATION = /^[，,、；;：:"']+|[，,、；;：:"']+$/g;
const EMPTY_QUOTE_PAIR = /(["“”‘’'])\s*\1/g;

export interface BilingualSubtitleText {
  english: string;
  translation: string;
}

/**
 * Normalize subtitle markup without limiting the amount of text. ASS override
 * blocks, line-break escapes and HTML tags are removed; `\N`/`\n` and block
 * HTML breaks become real line boundaries so bilingual tracks can be separated.
 */
export function cleanSubtitleText(text: string): string {
  if (typeof text !== 'string' || !text) return '';
  return text
    .replace(/\r\n?/g, '\n')
    .replace(ASS_OVERRIDE_BLOCK, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\\[Nn]/g, '\n')
    .replace(/\\h/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .split('\n')
    .map(line => line.replace(HORIZONTAL_SPACE, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

const addUnique = (target: Set<string>, value: string): void => {
  if (value) target.add(value);
};

/**
 * Split cleaned subtitle text into English and translation tracks. A mixed
 * single line such as `Keep learning. 继续学习。` yields both languages instead
 * of being classified wholesale as Chinese.
 */
export function splitBilingualSubtitleText(text: string): BilingualSubtitleText {
  const english = new Set<string>();
  const translation = new Set<string>();

  for (const line of cleanSubtitleText(text).split('\n')) {
    if (!line) continue;
    if (!CJK_CHAR.test(line)) {
      addUnique(english, line);
      continue;
    }

    if (LATIN_CHAR.test(line)) {
      addUnique(
        english,
        line
          .replace(CJK_CHAR_GLOBAL, ' ')
          .replace(CJK_PUNCTUATION_GLOBAL, ' ')
          .replace(EMPTY_QUOTE_PAIR, ' ')
          .replace(HORIZONTAL_SPACE, ' ')
          .trim()
      );
    }

    const translated = line
      .replace(LATIN_WORD_GLOBAL, ' ')
      .replace(HORIZONTAL_SPACE, ' ')
      .trim()
      .replace(WEAK_EDGE_PUNCTUATION, '')
      .trim();
    if (CJK_CHAR.test(translated)) addUnique(translation, translated);
  }

  return {
    english: [...english].join('\n'),
    translation: [...translation].join('\n')
  };
}

/** English-only view used by desktop subtitles, live captions and sentence study. */
export function toEnglishSubtitleText(text: string): string {
  return splitBilingualSubtitleText(text).english;
}

/** Translation-only view; English-only lines are intentionally excluded. */
export function toTranslationSubtitleText(text: string): string {
  return splitBilingualSubtitleText(text).translation;
}

/**
 * Canonical live/display text selection. English always stays first so turning
 * translation off removes only the translation track and never the English.
 */
export function formatBilingualSubtitleText(text: string, showTranslation = true): string {
  if (!showTranslation) return toEnglishSubtitleText(text);
  const { english, translation } = splitBilingualSubtitleText(text);
  return [english, translation].filter(Boolean).join('\n');
}
