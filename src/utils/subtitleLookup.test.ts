import {
  extractSubtitleAtTime, findSubtitleIndexAtTime, formatSubtitleTimestamp,
  getSubtitlePage, isSamePlaybackPosition, subtitleMatchesQuery
} from './subtitleLookup';
import type { SubtitleCue } from '../hooks/useSubtitle';

const cues: SubtitleCue[] = [
  { start: 0, end: 2, text: 'Hello world' },
  { start: 65, end: 68, text: 'A second cue' }
];

describe('subtitleLookup', () => {
  it('extracts the active cue text and its start time', () => {
    expect(extractSubtitleAtTime(cues, 66.2)).toEqual({ text: 'A second cue', startTime: 65 });
    expect(findSubtitleIndexAtTime(cues, 66.2)).toBe(1);
  });

  it('treats cue ends as exclusive and rejects gaps, empty cues and invalid time', () => {
    expect(extractSubtitleAtTime(cues, 2)).toBeNull();
    expect(extractSubtitleAtTime(cues, 20)).toBeNull();
    expect(extractSubtitleAtTime(cues, Number.NaN)).toBeNull();
    expect(extractSubtitleAtTime([{ start: 0, end: 2, text: '   ' }], 1)).toBeNull();
  });

  it('guards paused OCR results against a changed playback position', () => {
    expect(isSamePlaybackPosition(10, 10.2)).toBe(true);
    expect(isSamePlaybackPosition(10, 11)).toBe(false);
    expect(isSamePlaybackPosition(Number.NaN, 10)).toBe(false);
  });

  it('formats timestamps and searches both text and timestamps', () => {
    expect(formatSubtitleTimestamp(65.9)).toBe('01:05');
    expect(formatSubtitleTimestamp(3661)).toBe('01:01:01');
    expect(subtitleMatchesQuery(cues[1], 'SECOND')).toBe(true);
    expect(subtitleMatchesQuery(cues[1], '01:05')).toBe(true);
    expect(subtitleMatchesQuery(cues[1], '1:05')).toBe(true);
    expect(subtitleMatchesQuery(cues[1], '65')).toBe(true);
    expect(subtitleMatchesQuery(cues[1], 'missing')).toBe(false);
  });

  it('computes stable transcript windows', () => {
    expect(getSubtitlePage(0, 80)).toBe(0);
    expect(getSubtitlePage(80, 80)).toBe(1);
    expect(getSubtitlePage(159, 80)).toBe(1);
  });
});
