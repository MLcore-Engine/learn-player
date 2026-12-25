import type { SubtitleCue } from '../hooks/useSubtitle';
import { toEnglishSubtitleText } from './bilingualSubtitle';
import { findSubtitleAtTime } from './subtitleTiming';

const normalizeEnglishText = (text: string): string =>
  toEnglishSubtitleText(text).replace(/\s+/g, ' ').trim();

const endsSentence = (text: string): boolean => /[.!?。！？][”’"')\]]*$/.test(text);

/** Join nearby subtitle fragments when the next cue continues the same sentence. */
function continuesSentence(previous: SubtitleCue, next: SubtitleCue): boolean {
  return Boolean(previous.text && next.text)
    && next.start >= previous.end - 0.1 && next.start - previous.end <= 0.8
    && !endsSentence(previous.text)
    && (/^[a-z]/.test(next.text) || /[,;:—-]$/.test(previous.text));
}

const toEnglishCues = (cues: readonly SubtitleCue[]): SubtitleCue[] =>
  cues.flatMap(cue => {
    if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.end <= cue.start) return [];
    const text = normalizeEnglishText(cue.text);
    return text ? [{ ...cue, text }] : [];
  });

/**
 * Resolve an English-only study sentence at `time`. Translation-only tracks
 * are excluded before timing and sentence joining, so bilingual cues never leak
 * Chinese into the extracted clip/reference text.
 */
export function findSentenceAtTime(cues: readonly SubtitleCue[], time: number): SubtitleCue | null {
  if (!Number.isFinite(time)) return null;
  const englishCues = toEnglishCues(cues);
  if (!englishCues.length) return null;

  // A click often arrives just after the subtitle disappears. Prefer the
  // recently spoken cue, then the next nearby one during a short pause.
  const nearby = findSubtitleAtTime(englishCues, time)
    ?? englishCues.findLast(cue => cue.end <= time && time - cue.end <= 2)
    ?? englishCues.find(cue => cue.start > time && cue.start - time <= 2);
  if (!nearby) return null;

  let first = englishCues.indexOf(nearby);
  let last = first;
  while (first > 0 && englishCues[last].end - englishCues[first - 1].start <= 20
    && continuesSentence(englishCues[first - 1], englishCues[first])) {
    first--;
  }
  while (last + 1 < englishCues.length && englishCues[last + 1].end - englishCues[first].start <= 20
    && continuesSentence(englishCues[last], englishCues[last + 1])) {
    last++;
  }
  const text = englishCues.slice(first, last + 1).map(cue => cue.text).join(' ').replace(/\s+/g, ' ').trim();
  return text ? { start: englishCues[first].start, end: englishCues[last].end, text } : null;
}
