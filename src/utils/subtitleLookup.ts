import type { SubtitleCue } from '../hooks/useSubtitle';
import { findSubtitleAtTime } from './subtitleTiming';

export interface SubtitleLookupPayload {
  text: string;
  startTime: number;
}

export interface SubtitleTextSelection extends SubtitleLookupPayload {
  x: number;
  y: number;
  resumePlayback?: boolean;
}

/**
 * Resolve the cue at the captured playback position. An empty cue is not a
 * usable lookup result, even when its timing happens to include the position.
 */
export function extractSubtitleAtTime(
  cues: readonly SubtitleCue[],
  currentTime: number
): SubtitleLookupPayload | null {
  if (!Number.isFinite(currentTime)) return null;
  const cue = findSubtitleAtTime([...cues], currentTime);
  const text = cue?.text.trim() ?? '';
  if (!cue || !text || !Number.isFinite(cue.start)) return null;
  return { text, startTime: cue.start };
}

/** Keep a paused OCR frame tied to the position and video that produced it. */
export function isSamePlaybackPosition(
  previousTime: number,
  currentTime: number,
  tolerance = 0.25
): boolean {
  return Number.isFinite(previousTime)
    && Number.isFinite(currentTime)
    && Math.abs(previousTime - currentTime) <= tolerance;
}

export function formatSubtitleTimestamp(seconds: number): string {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const secs = safeSeconds % 60;
  const pad = (value: number): string => String(value).padStart(2, '0');
  return hours > 0
    ? `${pad(hours)}:${pad(minutes)}:${pad(secs)}`
    : `${pad(minutes)}:${pad(secs)}`;
}

/** Search both the visible timestamp and the subtitle text, case-insensitively. */
export function subtitleMatchesQuery(cue: SubtitleCue, rawQuery: string): boolean {
  const query = rawQuery.trim().toLocaleLowerCase();
  if (!query) return true;
  const timestamp = formatSubtitleTimestamp(cue.start);
  const unpaddedTimestamp = timestamp.replace(/\b0+(\d)/g, '$1');
  return cue.text.toLocaleLowerCase().includes(query)
    || timestamp.includes(query)
    || unpaddedTimestamp.includes(query)
    || String(Math.floor(cue.start)).includes(query);
}

export function getSubtitlePage(index: number, pageSize: number): number {
  return Math.floor(Math.max(0, index) / pageSize);
}

/** Binary-search the sorted cue list without allocating on timeupdate ticks. */
export function findSubtitleIndexAtTime(cues: readonly SubtitleCue[], time: number): number {
  if (!Number.isFinite(time)) return -1;
  let low = 0;
  let high = cues.length - 1;
  let candidate = -1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (cues[mid].start <= time) {
      candidate = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  if (candidate < 0) return -1;
  const cue = cues[candidate];
  return time >= cue.start && time < cue.end ? candidate : -1;
}
