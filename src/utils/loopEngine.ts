import type { SubtitleCue } from '../hooks/useSubtitle';

/** End-boundary tolerance shared by A/B, sentence and auto-pause checks. */
export const LOOP_END_TOLERANCE = 0.02;
/** Backward seeks farther than this are treated as leaving an A/B loop. */
export const AB_BACKWARD_TOLERANCE = 0.25;
/** Backward seeks farther than this are treated as leaving a sentence loop. */
export const SENTENCE_BACKWARD_TOLERANCE = 0.3;
/** Minimum accepted A/B segment length, in seconds. */
export const MIN_AB_SEGMENT_LENGTH = 0.2;

export const LOOP_COUNT_SEQUENCE = [0, 3, 5] as const;

export interface LoopSegment {
  start: number;
  end: number;
}

/** A/B loops restart at either end boundary or after a sufficiently large backward seek. */
export function isABLoopBoundary(time: number, start: number, end: number): boolean {
  return time >= end - LOOP_END_TOLERANCE || time < start - AB_BACKWARD_TOLERANCE;
}

/** Sentence loops restart at the end boundary or after a sufficiently large backward seek. */
export function isSentenceLoopBoundary(time: number, segment: LoopSegment): boolean {
  return time >= segment.end - LOOP_END_TOLERANCE;
}

export function isSentenceBackwardSeek(time: number, segment: LoopSegment): boolean {
  return time < segment.start - SENTENCE_BACKWARD_TOLERANCE;
}

/** A loop count of zero means unlimited repetitions. */
export function hasReachedLoopLimit(loopsDone: number, loopCount: number): boolean {
  return loopCount > 0 && loopsDone >= loopCount;
}

export function shouldAutoPause(
  mode: 'off' | 'ab' | 'sentence',
  autoPause: boolean,
  activeCue: SubtitleCue | null,
  time: number,
  pausedCue: SubtitleCue | null
): boolean {
  return (
    mode === 'off' &&
    autoPause &&
    activeCue !== null &&
    pausedCue !== activeCue &&
    time >= activeCue.end - LOOP_END_TOLERANCE
  );
}

/**
 * Cues are normalized in ascending start order. In a gap, the next cue is the
 * first one whose start is later than the current playback position.
 */
export function findNextCue(cues: SubtitleCue[], time: number): SubtitleCue | null {
  let low = 0;
  let high = cues.length;

  while (low < high) {
    const mid = (low + high) >>> 1;
    if (cues[mid].start <= time) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }

  return cues[low] ?? null;
}

export function nextLoopCount(current: number): number {
  const index = LOOP_COUNT_SEQUENCE.findIndex((value) => value === current);
  return LOOP_COUNT_SEQUENCE[(index + 1) % LOOP_COUNT_SEQUENCE.length];
}
