import { findSubtitleAtTime, findSubtitleCuesAtTime } from './subtitleTiming';
import type { SubtitleCue } from '../hooks/useSubtitle';

const cues: SubtitleCue[] = Array.from({ length: 10000 }, (_, index) => ({
  start: index * 2,
  end: index * 2 + 1.5,
  text: `cue-${index}`
}));

describe('findSubtitleAtTime', () => {
  it('handles empty input and gaps', () => {
    expect(findSubtitleAtTime([], 1)).toBeNull();
    expect(findSubtitleAtTime(cues, -1)).toBeNull();
    expect(findSubtitleAtTime(cues, 1.7)).toBeNull();
  });

  it('uses exclusive end boundaries for adjacent cues', () => {
    const adjacent = [{ start: 0, end: 1, text: 'a' }, { start: 1, end: 2, text: 'b' }];
    expect(findSubtitleAtTime(adjacent, 1)?.text).toBe('b');
  });

  it('finds cues across a large subtitle file', () => {
    expect(findSubtitleAtTime(cues, 19998.5)?.text).toBe('cue-9999');
    expect(findSubtitleAtTime(cues, 0)).toBe(cues[0]);
  });

  it('matches cues normalized from parseSync output (seconds, sorted by start)', () => {
    // 主进程 loadSubtitle 会把 parseSync 的毫秒/嵌套 data 结构归一化成如下形态
    const normalized: SubtitleCue[] = [
      { start: 0.25, end: 1, text: 'Zero' },
      { start: 1.5, end: 2.5, text: 'First' },
      { start: 2, end: 3.5, text: 'Second' }
    ];
    expect(findSubtitleAtTime(normalized, 0.24)).toBeNull();
    expect(findSubtitleAtTime(normalized, 0.25)?.text).toBe('Zero');
    expect(findSubtitleAtTime(normalized, 1.5)?.text).toBe('First');
    // 重叠区间取 start 最大的候选 cue
    expect(findSubtitleAtTime(normalized, 2.25)?.text).toBe('Second');
    expect(findSubtitleAtTime(normalized, 3.5)).toBeNull();
  });

  it('falls back to an earlier long cue when a later overlapping cue has ended', () => {
    const overlapping: SubtitleCue[] = [
      { start: 0, end: 10, text: 'Continuous translation' },
      { start: 5, end: 6, text: 'Short English cue' }
    ];
    expect(findSubtitleAtTime(overlapping, 5.5)?.text).toBe('Short English cue');
    expect(findSubtitleAtTime(overlapping, 6)?.text).toBe('Continuous translation');
    expect(findSubtitleAtTime(overlapping, 10)).toBeNull();
  });

  it('returns all active cues in original cue order for bilingual merging', () => {
    const overlapping: SubtitleCue[] = [
      { start: 0, end: 10, text: '持续的中文字幕' },
      { start: 2, end: 4, text: 'I agree.' },
      { start: 3, end: 5, text: '我同意。' },
      { start: 5, end: 7, text: 'Next sentence.' }
    ];
    expect(findSubtitleCuesAtTime(overlapping, 3.5).map(cue => cue.text)).toEqual([
      '持续的中文字幕', 'I agree.', '我同意。'
    ]);
    expect(findSubtitleCuesAtTime(overlapping, 4).map(cue => cue.text)).toEqual([
      '持续的中文字幕', '我同意。'
    ]);
    expect(findSubtitleCuesAtTime(overlapping, NaN)).toEqual([]);
  });
});
