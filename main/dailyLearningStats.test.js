/** @jest-environment node */
const { initializeDatabase } = require('./database');
const { localDateKey } = require('./learningTime');
const { getDailyLearningStats } = require('./dailyLearningStats');

let NativeDatabase;
try {
  NativeDatabase = require('better-sqlite3');
  const probe = new NativeDatabase(':memory:');
  probe.close();
} catch (_) {
  NativeDatabase = null;
}

const emptyDb = {
  prepare: () => ({ all: () => [] })
};

const localIso = (year, month, day, hour = 12, minute = 0) =>
  new Date(year, month - 1, day, hour, minute).toISOString();
const localSqlite = (year, month, day, hour = 12, minute = 0) =>
  localIso(year, month, day, hour, minute).slice(0, 19).replace('T', ' ');

const emptyStat = (date) => ({ date, count: 0, reviewed: 0, seconds: 0, clips: 0 });

describe('daily learning stats validation', () => {
  it.each([0, 91, 1.5, NaN, '7', null])('rejects invalid days: %p', (days) => {
    expect(() => getDailyLearningStats(null, { days })).toThrow(/days/);
  });

  it.each([
    '',
    '2026-2-03',
    '2026-02-3',
    '2026-02-30',
    '2025-02-29',
    '2026-13-01',
    '2026-00-10',
    '2026-01-00',
    'not-a-date',
    null,
    20260203
  ])('rejects invalid endDate: %p', (endDate) => {
    expect(() => getDailyLearningStats(null, { endDate })).toThrow(/endDate/);
  });

  it('accepts a real leap day and the 90-day upper bound', () => {
    const result = getDailyLearningStats(emptyDb, { days: 90, endDate: '2024-02-29' });
    expect(result).toHaveLength(90);
    expect(result[0].date).toBe('2023-12-02');
    expect(result[89]).toEqual(emptyStat('2024-02-29'));
  });

  it('supports a single-day inclusive range', () => {
    expect(getDailyLearningStats(emptyDb, { days: 1, endDate: '2026-03-10' }))
      .toEqual([emptyStat('2026-03-10')]);
  });
});

(NativeDatabase ? describe : describe.skip)('daily learning stats aggregation', () => {
  let db;

  beforeEach(() => {
    db = new NativeDatabase(':memory:');
    initializeDatabase(db);
  });

  afterEach(() => db.close());

  it('aggregates each store by local day, excludes out-of-range rows, and fills gaps', () => {
    const insertHighlight = db.prepare(`
      INSERT INTO highlights (id, video_path, original_text, created_at)
      VALUES (?, ?, ?, ?)
    `);
    insertHighlight.run('before', '/video.mp4', 'before', localIso(2026, 3, 7, 23, 59));
    insertHighlight.run('h1', '/video.mp4', 'one', localIso(2026, 3, 9, 0, 15));
    insertHighlight.run('h1-legacy', '/video.mp4', 'one-legacy', localSqlite(2026, 3, 9, 0, 0));
    insertHighlight.run('h2', '/video.mp4', 'two', localIso(2026, 3, 10, 23, 45));
    insertHighlight.run('h2-legacy', '/video.mp4', 'two-legacy', localSqlite(2026, 3, 10, 0, 0));
    insertHighlight.run('invalid', '/video.mp4', 'invalid', 'not-a-date');
    insertHighlight.run('after-boundary', '/video.mp4', 'after-boundary', localSqlite(2026, 3, 11, 0, 0));
    insertHighlight.run('after', '/video.mp4', 'after', localIso(2026, 3, 11, 0, 15));

    const insertReview = db.prepare(`
      INSERT INTO review_logs (id, highlight_id, reviewed_at, source)
      VALUES (?, ?, ?, 'test')
    `);
    insertReview.run('r-before', 'h1', localIso(2026, 3, 7, 23, 59));
    insertReview.run('r1', 'h1', localIso(2026, 3, 9, 8));
    insertReview.run('r1-legacy', 'h1', localSqlite(2026, 3, 9, 0, 0));
    insertReview.run('r2', 'h1', localIso(2026, 3, 9, 21));
    insertReview.run('r3', 'h2', localIso(2026, 3, 10, 22));
    insertReview.run('r3-legacy', 'h2', localSqlite(2026, 3, 10, 0, 0));
    insertReview.run('r-invalid', 'h2', 'not-a-date');
    insertReview.run('r-after-boundary', 'h2', localSqlite(2026, 3, 11, 0, 0));
    insertReview.run('r-after', 'h2', localIso(2026, 3, 11, 0, 15));

    const insertClip = db.prepare(`
      INSERT INTO clips (id, highlight_id, start_time, end_time, audio, saved_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const audio = Buffer.from([1, 2, 3]);
    const saved = localIso(2026, 3, 11, 12);
    insertClip.run('c-before', 'h1', 1, 2, audio, saved, localIso(2026, 3, 7, 23, 59), saved);
    insertClip.run('c1', 'h1', 0, 1, audio, saved, localIso(2026, 3, 9, 0, 15), saved);
    insertClip.run('c1-legacy', 'h1', 0, 2, audio, saved, localSqlite(2026, 3, 9, 0, 0), saved);
    insertClip.run('c2', 'h2', 0, 1, audio, saved, localIso(2026, 3, 10, 23, 45), saved);
    insertClip.run('c2-legacy', 'h2', 0, 2, audio, saved, localSqlite(2026, 3, 10, 0, 0), saved);
    insertClip.run('c-invalid', 'h2', 1, 3, audio, saved, 'not-a-date', saved);
    insertClip.run('c-after-boundary', 'h2', 1, 4, audio, saved, localSqlite(2026, 3, 11, 0, 0), saved);
    insertClip.run('c-after', 'h2', 1, 2, audio, saved, localIso(2026, 3, 11, 0, 15), saved);

    const insertUsage = db.prepare('INSERT INTO daily_usage (date, session_time) VALUES (?, ?)');
    insertUsage.run('2026-03-07', 999);
    insertUsage.run('2026-03-08', 0);
    insertUsage.run('2026-03-09', 125);
    insertUsage.run('2026-03-10', 45);
    insertUsage.run('2026-03-11', 999);

    expect(getDailyLearningStats(db, { days: 3, endDate: '2026-03-10' })).toEqual([
      emptyStat('2026-03-08'),
      { date: '2026-03-09', count: 2, reviewed: 3, seconds: 125, clips: 2 },
      { date: '2026-03-10', count: 2, reviewed: 2, seconds: 45, clips: 2 }
    ]);
  });

  it('defaults to seven chronological local dates ending today', () => {
    const result = getDailyLearningStats(db);
    const expectedDates = [];
    for (let i = 6; i >= 0; i--) {
      const date = new Date();
      date.setDate(date.getDate() - i);
      expectedDates.push(localDateKey(date));
    }

    expect(result.map(stat => stat.date)).toEqual(expectedDates);
    expect(result).toEqual(expectedDates.map(emptyStat));
  });
});
