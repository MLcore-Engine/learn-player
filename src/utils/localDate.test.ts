import { formatLocalDate, isValidDateKey } from './localDate';

describe('local date helpers', () => {
  it('formats the local calendar date rather than shifting via UTC', () => {
    expect(formatLocalDate(new Date(2026, 0, 2, 0, 30))).toBe('2026-01-02');
  });

  it('validates real calendar dates', () => {
    expect(isValidDateKey('2024-02-29')).toBe(true);
    expect(isValidDateKey('2026-02-29')).toBe(false);
    expect(isValidDateKey('2026-13-01')).toBe(false);
    expect(isValidDateKey('2026-1-01')).toBe(false);
  });
});
