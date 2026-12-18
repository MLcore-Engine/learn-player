import type { SubtitleCue } from '../hooks/useSubtitle';
import {
  findNextCue,
  hasReachedLoopLimit,
  isABLoopBoundary,
  isSentenceBackwardSeek,
  isSentenceLoopBoundary,
  nextLoopCount,
  shouldAutoPause
} from './loopEngine';

const cues: SubtitleCue[] = [
  { start: 0, end: 2, text: 'first' },
  { start: 5, end: 7, text: 'second' },
  { start: 10, end: 12, text: 'third' }
];

describe('loopEngine', () => {
  it('detects A/B end boundaries with the 20ms tolerance', () => {
    expect(isABLoopBoundary(4.97, 1, 5)).toBe(false);
    expect(isABLoopBoundary(4.98, 1, 5)).toBe(true);
    expect(isABLoopBoundary(5.1, 1, 5)).toBe(true);
  });

  it('detects A/B backward seeks outside the 250ms tolerance', () => {
    expect(isABLoopBoundary(0.76, 1, 5)).toBe(false);
    expect(isABLoopBoundary(0.74, 1, 5)).toBe(true);
  });

  it('detects sentence end and backward-seek boundaries', () => {
    const segment = { start: 5, end: 7 };
    expect(isSentenceLoopBoundary(6.97, segment)).toBe(false);
    expect(isSentenceLoopBoundary(6.98, segment)).toBe(true);
    expect(isSentenceBackwardSeek(4.71, segment)).toBe(false);
    expect(isSentenceBackwardSeek(4.69, segment)).toBe(true);
  });

  it('treats zero as unlimited and otherwise stops at the configured count', () => {
    expect(hasReachedLoopLimit(99, 0)).toBe(false);
    expect(hasReachedLoopLimit(2, 3)).toBe(false);
    expect(hasReachedLoopLimit(3, 3)).toBe(true);
    expect(hasReachedLoopLimit(4, 3)).toBe(true);
  });

  it('auto-pauses only an unpaused ending cue while looping is off', () => {
    const cue = cues[0];
    expect(shouldAutoPause('off', true, cue, 1.97, null)).toBe(false);
    expect(shouldAutoPause('off', true, cue, 1.98, null)).toBe(true);
    expect(shouldAutoPause('off', true, cue, 1.98, cue)).toBe(false);
    expect(shouldAutoPause('off', false, cue, 1.98, null)).toBe(false);
    expect(shouldAutoPause('ab', true, cue, 1.98, null)).toBe(false);
    expect(shouldAutoPause('sentence', true, cue, 1.98, null)).toBe(false);
    expect(shouldAutoPause('off', true, null, 1.98, null)).toBe(false);
  });

  it('chooses the nearest following cue in a gap and null after the last cue', () => {
    expect(findNextCue(cues, 2)).toBe(cues[1]);
    expect(findNextCue(cues, 4.9)).toBe(cues[1]);
    expect(findNextCue(cues, 7)).toBe(cues[2]);
    expect(findNextCue(cues, 12)).toBeNull();
    expect(findNextCue([], 0)).toBeNull();
  });

  it('cycles loop counts through unlimited, three and five', () => {
    expect(nextLoopCount(0)).toBe(3);
    expect(nextLoopCount(3)).toBe(5);
    expect(nextLoopCount(5)).toBe(0);
  });
});
