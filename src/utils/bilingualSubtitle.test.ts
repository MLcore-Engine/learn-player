import {
  cleanSubtitleText,
  formatBilingualSubtitleText,
  splitBilingualSubtitleText,
  toEnglishSubtitleText,
  toTranslationSubtitleText
} from './bilingualSubtitle';

describe('bilingualSubtitle', () => {
  it('cleans ASS/HTML markup and line escapes without truncating long text', () => {
    const longEnglish = `Keep learning. ${'A useful sentence. '.repeat(400)}`.trim();
    const raw = `{\\an8}<font color="#fff">${longEnglish}</font><br>继续学习。\\N第二行`;
    const cleaned = cleanSubtitleText(raw);

    expect(cleaned).toBe(`${longEnglish}\n继续学习。\n第二行`);
    expect(cleaned).toContain(longEnglish);
    expect(splitBilingualSubtitleText(raw).english).toBe(longEnglish);
    expect(splitBilingualSubtitleText(raw).translation).toBe('继续学习。\n第二行');
  });

  it('splits a mixed single line into English and translation instead of treating it as Chinese-only', () => {
    expect(splitBilingualSubtitleText('Keep learning. 继续学习。')).toEqual({
      english: 'Keep learning.',
      translation: '继续学习。'
    });
    expect(toEnglishSubtitleText('Keep learning. 继续学习。')).toBe('Keep learning.');
    expect(toTranslationSubtitleText('Keep learning. 继续学习。')).toBe('继续学习。');
  });

  it('keeps inline English words while extracting the translation segment', () => {
    expect(splitBilingualSubtitleText('Hello 你好，world!')).toEqual({
      english: 'Hello world!',
      translation: '你好'
    });
    expect(splitBilingualSubtitleText('I said "你好" today.')).toEqual({
      english: 'I said today.',
      translation: '你好'
    });
  });

  it('preserves line order, deduplicates exact tracks, and keeps non-CJK cues in English', () => {
    expect(splitBilingualSubtitleText('[Phone rings]\n你好世界\nHello world\n你好世界\nAgain')).toEqual({
      english: '[Phone rings]\nHello world\nAgain',
      translation: '你好世界'
    });
  });

  it('selects English and translation without losing either track', () => {
    const raw = 'Keep learning.\n继续学习。';
    expect(formatBilingualSubtitleText(raw, true)).toBe('Keep learning.\n继续学习。');
    expect(formatBilingualSubtitleText(raw, false)).toBe('Keep learning.');
    expect(formatBilingualSubtitleText('只有中文。', false)).toBe('');
    expect(formatBilingualSubtitleText('English only', true)).toBe('English only');
  });
});
