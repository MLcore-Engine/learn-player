import type { SubtitleCue } from '../hooks/useSubtitle';
import { findSubtitleAtTime } from './subtitleTiming';

const cleanText = (text: string): string => text.replace(/\{\\[^{}\r\n]*\}/g, '').replace(/\\[Nnh]/g, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const endsSentence = (text: string): boolean => /[.!?。！？][”’"')\]]*$/.test(text);

/** Join nearby subtitle fragments when the next cue continues the same sentence. */
function continuesSentence(previous: SubtitleCue, next: SubtitleCue): boolean {
  const previousText = cleanText(previous.text);
  const nextText = cleanText(next.text);
  return Boolean(previousText && nextText)
    && next.start >= previous.end - 0.1 && next.start - previous.end <= 0.8
    && !endsSentence(previousText)
    && (/^[a-z]/.test(nextText) || /[,;:—-]$/.test(previousText));
}

export function findSentenceAtTime(cues: SubtitleCue[], time: number): SubtitleCue | null {
  if (!Number.isFinite(time)) return null;
  const active = findSubtitleAtTime(cues, time);
  // A click often arrives just after the subtitle disappears. Prefer the
  // recently spoken cue, then the next nearby one during a short pause.
  const nearby = active ?? cues.findLast(cue => cue.end <= time && time - cue.end <= 2)
    ?? cues.find(cue => cue.start > time && cue.start - time <= 2);
  if (!nearby) return null;

  let first = cues.indexOf(nearby);
  let last = first;
  while (first > 0 && cues[last].end - cues[first - 1].start <= 20
    && continuesSentence(cues[first - 1], cues[first])) {
    first--;
  }
  while (last + 1 < cues.length && cues[last + 1].end - cues[first].start <= 20
    && continuesSentence(cues[last], cues[last + 1])) {
    last++;
  }
  const text = cues.slice(first, last + 1).map(cue => cleanText(cue.text)).join(' ').trim();
  return text ? { start: cues[first].start, end: cues[last].end, text } : null;
}
