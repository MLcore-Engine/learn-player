import { findSentenceAtTime } from './sentenceTiming';
import type { SubtitleCue } from '../hooks/useSubtitle';

describe('findSentenceAtTime', () => {
  it('joins nearby English fragments and cleans ASS/HTML markup', () => {
    const cues: SubtitleCue[] = [
      { start: 8, end: 11, text: '{\\an2}<i>I wanted to</i>' },
      { start: 11.1, end: 13, text: 'learn English.\\N继续学习。' }
    ];
    expect(findSentenceAtTime(cues, 12)).toEqual({
      start: 8,
      end: 13,
      text: 'I wanted to learn English.'
    });
  });

  it('extracts only English from a mixed single-line bilingual cue', () => {
    const cues: SubtitleCue[] = [{ start: 1, end: 4, text: 'Keep learning. 继续学习。' }];
    expect(findSentenceAtTime(cues, 2)?.text).toBe('Keep learning.');
  });

  it('ignores a later-starting Chinese translation track when choosing the active English cue', () => {
    const cues: SubtitleCue[] = [
      { start: 0, end: 10, text: '持续的中文字幕' },
      { start: 2, end: 4, text: 'I agree.' },
      { start: 3, end: 5, text: '我同意。' }
    ];
    expect(findSentenceAtTime(cues, 3.5)).toEqual({ start: 2, end: 4, text: 'I agree.' });
    // 英文在 4 秒结束，5 秒时只能把最近 2 秒内的英文当作“刚消失”的句子。
    expect(findSentenceAtTime(cues, 5)?.text).toBe('I agree.');
  });

  it('uses exclusive end boundaries and returns null for translation-only cues', () => {
    const cues: SubtitleCue[] = [
      { start: 0, end: 1, text: 'First sentence.' },
      { start: 1, end: 2, text: 'Second sentence.' },
      { start: 2, end: 5, text: '只有中文。' }
    ];
    expect(findSentenceAtTime(cues, 1)?.text).toBe('Second sentence.');
    expect(findSentenceAtTime(cues, 4.5)).toBeNull();
  });

  it('keeps long text intact and preserves recent/next cue fallback', () => {
    const longSentence = `This is a deliberately long subtitle ${'with many details '.repeat(150)}and an ending.`.trim();
    const cues: SubtitleCue[] = [
      { start: 0, end: 4, text: longSentence },
      { start: 6, end: 8, text: 'Next sentence.' }
    ];
    expect(findSentenceAtTime(cues, 2)?.text).toBe(longSentence);
    expect(findSentenceAtTime(cues, 5)?.text).toBe(longSentence);
    expect(findSentenceAtTime([{ start: 6, end: 8, text: 'Next sentence.' }], 5.5)?.text).toBe('Next sentence.');
  });
});
