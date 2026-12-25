import { createLiveCueLookup, liveTranscript, splitBilingualCue } from './liveSubtitles';

it('combines overlapping bilingual cues, deduplicates lines, and preserves the English cue time', () => {
  const lookup = createLiveCueLookup([
    { start: 0, end: 10, text: '持续的中文字幕' },
    { start: 2, end: 4, text: 'I agree.' },
    { start: 2, end: 4, text: 'I agree.' },
    { start: 3, end: 5, text: '我同意。' },
    { start: 5, end: 7, text: 'Next sentence.' }
  ]);
  const current = lookup(3.5);
  expect(current?.start).toBe(2);
  expect(current?.end).toBe(4);
  expect(splitBilingualCue(current)).toEqual({ english: 'I agree.', translation: '持续的中文字幕\n我同意。' });
  expect(splitBilingualCue(lookup(5))).toEqual({ english: 'Next sentence.', translation: '持续的中文字幕' });
  expect(lookup(10)).toBeNull();
  expect(lookup(NaN)).toBeNull();
});

it('splits a mixed single line and cleans markup without truncating long text', () => {
  expect(splitBilingualCue({ start: 0, end: 2, text: 'Keep learning. 继续学习。' })).toEqual({
    english: 'Keep learning.',
    translation: '继续学习。'
  });

  const longEnglish = `Keep learning. ${'A long sentence keeps every detail. '.repeat(120)}`.trim();
  const split = splitBilingualCue({
    start: 0,
    end: 2,
    text: `{\\an8}<font color="#fff">${longEnglish}</font>\\N继续学习。`
  });
  expect(split).toEqual({ english: longEnglish, translation: '继续学习。' });
  expect(split.english).toHaveLength(longEnglish.length);
});

it('uses each track end boundary when English and translation share a start', () => {
  const cues = [
    { start: 0, end: 4, text: 'Keep learning.' },
    { start: 0, end: 6, text: '继续学习。' }
  ];
  const lookup = createLiveCueLookup(cues);

  expect(splitBilingualCue(lookup(3.5))).toEqual({ english: 'Keep learning.', translation: '继续学习。' });
  // End is exclusive: at 4s the English track has expired while translation continues.
  expect(splitBilingualCue(lookup(4))).toEqual({ english: '', translation: '继续学习。' });
  expect(lookup(6)).toBeNull();
});

it('marks only the currently valid interval in liveTranscript when tracks end at different times', () => {
  const cues = [
    { start: 0, end: 4, text: 'Keep learning.' },
    { start: 0, end: 6, text: '继续学习。' }
  ];

  const active = liveTranscript(cues, 3.5, true);
  expect(active.find(row => row.current)).toMatchObject({ time: 0, text: 'Keep learning.\n继续学习。' });

  const translationOnly = liveTranscript(cues, 4.5, true);
  expect(translationOnly.filter(row => row.current)).toEqual([
    { time: 4, text: '继续学习。', current: true }
  ]);
  expect(translationOnly.some(row => row.current && row.text.includes('Keep learning.'))).toBe(false);

  const englishOnly = liveTranscript(cues, 4.5, false);
  expect(englishOnly.some(row => row.current)).toBe(false);
});

it('merges overlapping tracks by active time and preserves original cue order', () => {
  const cues = [
    { start: 0, end: 10, text: '持续的中文字幕' },
    { start: 2, end: 4, text: 'I agree.' },
    { start: 5, end: 7, text: 'Next sentence.' }
  ];

  const transcript = liveTranscript(cues, 3.5, true);
  expect(transcript.map(row => row.time)).toEqual([0, 2, 4, 5, 7]);
  expect(transcript.filter(row => row.current)).toEqual([
    { time: 2, text: 'I agree.\n持续的中文字幕', current: true }
  ]);

  expect(liveTranscript(cues, 4.5, true).find(row => row.current)).toEqual({
    time: 4, text: '持续的中文字幕', current: true
  });
  expect(liveTranscript(cues, 5, true).find(row => row.current)).toEqual({
    time: 5, text: 'Next sentence.\n持续的中文字幕', current: true
  });
});

it('honors translation visibility while keeping English and clean boundaries', () => {
  const cues = [
    { start: 0, end: 1, text: '{\\an8}<i>First sentence.</i>' },
    { start: 1, end: 2, text: '第二句。' }
  ];
  expect(liveTranscript(cues, 0.5, true)).toEqual([
    { time: 0, text: 'First sentence.', current: true },
    { time: 1, text: '第二句。', current: false }
  ]);
  expect(liveTranscript(cues, 1, false)).toEqual([
    { time: 0, text: 'First sentence.', current: false }
  ]);
  expect(liveTranscript(cues, NaN, true)).toEqual([]);
});

it('does not truncate long transcript text', () => {
  const longEnglish = `A long caption ${'with every word retained '.repeat(150)}`.trim();
  const rows = liveTranscript([{ start: 0, end: 5, text: longEnglish }], 2, true);
  expect(rows).toEqual([{ time: 0, text: longEnglish, current: true }]);
});

it('keeps chronological cue order and exclusive boundaries in liveTranscript', () => {
  const cues = [
    { start: 0, end: 1, text: 'First.' },
    { start: 1, end: 2, text: 'Second.' },
    { start: 2, end: 3, text: 'Third.' }
  ];
  expect(liveTranscript(cues, 1, false).map(row => [row.time, row.text, row.current])).toEqual([
    [0, 'First.', false],
    [1, 'Second.', true],
    [2, 'Third.', false]
  ]);
  expect(liveTranscript(cues, 2, false).find(row => row.current)).toEqual({
    time: 2, text: 'Third.', current: true
  });
  expect(liveTranscript(cues, 3, false).some(row => row.current)).toBe(false);
});
