/** Locate the English word under a caret in a rendered subtitle text node. */
export function wordAtSubtitleOffset(text: string, offset: number): { text: string; start: number; end: number } | null {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return null;
  for (const match of text.matchAll(/[A-Za-z]+(?:[’'-][A-Za-z]+)*/g)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (offset >= start && offset <= end) return { text: match[0], start, end };
  }
  return null;
}
