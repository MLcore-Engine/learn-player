import { wordAtSubtitleOffset } from './subtitleWord';

it('finds words and contractions at a subtitle caret', () => {
  expect(wordAtSubtitleOffset("I would've known.", 5)).toEqual({ text: "would've", start: 2, end: 10 });
  expect(wordAtSubtitleOffset('Hello world.', 8)?.text).toBe('world');
  expect(wordAtSubtitleOffset('Hello world.', 12)).toBeNull();
});
