import { applySubtitleLanguageMode, toEnglishSubtitleText, type SubtitleLanguageMode } from './subtitleLanguage';
import type { SubtitleCue } from '../hooks/useSubtitle';

const cues: SubtitleCue[] = [
  { start: 0, end: 2, text: '中文\nHello world.', position: 'top' },
  { start: 2, end: 4, text: '只有中文。' },
  { start: 4, end: 6, text: 'Hello 你好，world!' },
  { start: 6, end: 8, text: '[Phone rings]' },
  { start: 8, end: 10, text: 'Wait — I know it.' }
];

describe('subtitleLanguage', () => {
  it('keeps English lines and removes Chinese-only lines', () => {
    expect(toEnglishSubtitleText(cues[0].text)).toBe('Hello world.');
    expect(toEnglishSubtitleText(cues[1].text)).toBe('');
  });

  it('preserves English words from a mixed line and cleans CJK punctuation', () => {
    expect(toEnglishSubtitleText(cues[2].text)).toBe('Hello world!');
    expect(toEnglishSubtitleText(cues[3].text)).toBe('[Phone rings]');
    expect(toEnglishSubtitleText(cues[4].text)).toBe('Wait — I know it.');
  });

  it('does not classify a mixed single line as Chinese-only when translation is off', () => {
    const mixed = [{ start: 0, end: 3, text: 'Keep learning. 继续学习。' }];
    expect(applySubtitleLanguageMode(mixed, 'english')).toEqual([
      { start: 0, end: 3, text: 'Keep learning.' }
    ]);
    expect(applySubtitleLanguageMode(mixed, 'bilingual')).toEqual(mixed);
  });

  it('filters English-only cues without mutating timing or position', () => {
    expect(applySubtitleLanguageMode(cues, 'english')).toEqual([
      { start: 0, end: 2, text: 'Hello world.', position: 'top' },
      { start: 4, end: 6, text: 'Hello world!' },
      { start: 6, end: 8, text: '[Phone rings]' },
      { start: 8, end: 10, text: 'Wait — I know it.' }
    ]);
    expect(cues[0].text).toBe('中文\nHello world.');
  });

  it('cleans markup in both modes and preserves arbitrarily long text', () => {
    const longEnglish = `Keep learning. ${'More context. '.repeat(300)}`.trim();
    const raw: SubtitleCue[] = [{ start: 0, end: 5, text: `{\\an8}<b>${longEnglish}</b>\\N继续学习。` }];
    expect(applySubtitleLanguageMode(raw, 'english')[0].text).toBe(longEnglish);
    expect(applySubtitleLanguageMode(raw, 'bilingual')[0].text).toBe(`${longEnglish}\n继续学习。`);
    expect(applySubtitleLanguageMode(raw, 'english')[0].text).toHaveLength(longEnglish.length);
  });

  it('restores every original cue in bilingual mode', () => {
    expect(applySubtitleLanguageMode(cues, 'bilingual')).toEqual(cues);
  });

  it('accepts both language mode literals', () => {
    const modes: SubtitleLanguageMode[] = ['english', 'bilingual'];
    expect(modes.map(mode => applySubtitleLanguageMode(cues, mode).length)).toEqual([4, 5]);
  });
});
