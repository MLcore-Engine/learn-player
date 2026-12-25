import type { SubtitleCue } from '../hooks/useSubtitle';
import type { LiveShowcase } from '../types/live';
import {
  cleanSubtitleText,
  formatBilingualSubtitleText,
  splitBilingualSubtitleText,
  type BilingualSubtitleText
} from './bilingualSubtitle';

const validCue = (cue: SubtitleCue): boolean =>
  Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.end > cue.start;

const upperBoundStart = (cues: readonly SubtitleCue[], time: number): number => {
  let low = 0;
  let high = cues.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (cues[middle].start <= time) low = middle + 1;
    else high = middle;
  }
  return low;
};

/**
 * Index normalized cues so overlapping English and Chinese tracks can appear
 * together, including files that store each language as its own timed cue.
 * Only cues active at `time` participate in the returned text; end is the
 * earliest active end because that is when the combined text stops being valid.
 */
export function createLiveCueLookup(cues: readonly SubtitleCue[]): (time: number) => SubtitleCue | null {
  const usable = cues.filter(validCue);
  const maxEnds: number[] = [];
  usable.forEach((cue, index) => {
    maxEnds[index] = Math.max(cue.end, maxEnds[index - 1] ?? 0);
  });

  return time => {
    if (!Number.isFinite(time)) return null;
    const endIndex = upperBoundStart(usable, time);
    const active: SubtitleCue[] = [];
    for (let index = endIndex - 1; index >= 0 && maxEnds[index] > time; index--) {
      if (usable[index].end > time) active.push(usable[index]);
    }
    if (!active.length) return null;

    active.reverse();
    const cleaned = active
      .map(cue => ({ ...cue, text: cleanSubtitleText(cue.text) }))
      .filter(cue => cue.text);
    if (!cleaned.length) return null;

    const anchor = cleaned.find(cue => splitBilingualSubtitleText(cue.text).english) ?? cleaned[0];
    return {
      start: anchor.start,
      end: Math.min(...cleaned.map(cue => cue.end)),
      text: cleaned.map(cue => cue.text).join('\n')
    };
  };
}

/**
 * Split the original subtitle lines without generating or translating anything.
 * English-only renderer preferences must not discard the bilingual source used
 * by the live stage.
 */
export function splitBilingualCue(cue: SubtitleCue | null): BilingualSubtitleText {
  return cue ? splitBilingualSubtitleText(cue.text) : { english: '', translation: '' };
}

const nearbyCandidates = (cues: readonly SubtitleCue[], time: number): SubtitleCue[] => {
  if (!cues.length || !Number.isFinite(time)) return [];
  const upper = upperBoundStart(cues, time);
  const windowStartIndex = Math.max(0, upper - 4);
  const windowEndIndex = Math.min(cues.length, upper + 5);
  const nearby = cues.slice(windowStartIndex, windowEndIndex).filter(validCue);
  const activeIndices = new Set<number>();

  for (let index = 0; index < cues.length; index++) {
    if (validCue(cues[index]) && cues[index].start <= time && time < cues[index].end) {
      activeIndices.add(index);
    }
  }

  const starts = nearby.map(cue => cue.start);
  const ends = nearby.map(cue => cue.end);
  const visibleStart = Math.min(time, ...(starts.length ? starts : [time]));
  const visibleEnd = Math.max(time, ...(ends.length ? ends : [time]));
  const selected = new Set<number>(activeIndices);

  for (let index = 0; index < cues.length; index++) {
    const cue = cues[index];
    if (validCue(cue) && cue.end > visibleStart && cue.start < visibleEnd) selected.add(index);
  }

  return [...selected]
    .sort((left, right) => left - right)
    .map(index => cues[index]);
};

/**
 * Include a few nearby actual cues, merging language tracks over their real
 * active intervals. A translation that outlives its English cue becomes a
 * translation-only row after the English end boundary; an expired English cue
 * is never marked current or carried into the active caption.
 */
export function liveTranscript(
  cues: readonly SubtitleCue[],
  time: number,
  showTranslation: boolean
): LiveShowcase['transcript'] {
  if (!cues.length || !Number.isFinite(time)) return [];
  const candidates = nearbyCandidates(cues, time);
  if (!candidates.length) return [];

  const visibleStart = Math.min(time, ...candidates.map(cue => cue.start));
  const visibleEnd = Math.max(time, ...candidates.map(cue => cue.end));
  const boundaries = new Set<number>([visibleStart, visibleEnd]);
  for (const cue of candidates) {
    boundaries.add(Math.max(visibleStart, Math.min(visibleEnd, cue.start)));
    boundaries.add(Math.max(visibleStart, Math.min(visibleEnd, cue.end)));
  }
  const sortedBoundaries = [...boundaries].filter(Number.isFinite).sort((left, right) => left - right);

  const rows: LiveShowcase['transcript'] = [];
  for (let index = 0; index < sortedBoundaries.length - 1; index++) {
    const start = sortedBoundaries[index];
    const end = sortedBoundaries[index + 1];
    if (end <= start) continue;

    const active = candidates.filter(cue => cue.start <= start && cue.end > start);
    if (!active.length) continue;

    const text = formatBilingualSubtitleText(active.map(cue => cue.text).join('\n'), showTranslation);
    if (!text) continue;
    rows.push({ time: start, text, current: time >= start && time < end });
  }

  if (!rows.length) return [];
  let anchorIndex = rows.findIndex(row => row.current);
  if (anchorIndex < 0) {
    anchorIndex = 0;
    for (let index = rows.length - 1; index >= 0; index--) {
      if (rows[index].time <= time) {
        anchorIndex = index;
        break;
      }
    }
  }
  const start = Math.max(0, Math.min(anchorIndex - 2, rows.length - 6));
  return rows.slice(start, start + 6);
}
