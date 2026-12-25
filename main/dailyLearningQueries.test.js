/** @jest-environment node */
const { execFileSync } = require('child_process');
const path = require('path');
const { initializeDatabase } = require('./database');
const { getDailyLearningStats } = require('./dailyLearningStats');
const studyPlanStore = require('./studyPlanStore');
const queries = require('./dailyLearningQueries');

let NativeDatabase;
try {
  NativeDatabase = require('better-sqlite3');
  const probe = new NativeDatabase(':memory:');
  probe.close();
} catch (_) {
  NativeDatabase = null;
}

const localDate = (year, month, day, hour = 0, minute = 0, second = 0, ms = 0) =>
  new Date(year, month - 1, day, hour, minute, second, ms);
const legacyTimestamp = (date) => date.toISOString().slice(0, 19).replace('T', ' ');

function createRecordingDb(db) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        get(...params) {
          calls.push({ sql, params });
          return statement.get(...params);
        },
        all(...params) {
          calls.push({ sql, params });
          return statement.all(...params);
        }
      };
    }
  };
}

function legacyHighlightsStats(db, now) {
  const nowIso = now.toISOString();
  const total = db.prepare('SELECT COUNT(*) as count FROM review_items').get().count;
  const dueHighlights = db.prepare(`
    SELECT COUNT(*) as count FROM review_items h
    WHERE (h.status IS NULL OR h.status != 'archived')
      AND (julianday(h.next_review) IS NULL OR julianday(h.next_review) <= julianday(?))
  `).get(nowIso).count;
  const byStatus = db.prepare('SELECT status, COUNT(*) as count FROM review_items GROUP BY status').all();
  const totalVideos = db.prepare('SELECT COUNT(DISTINCT video_path) as count FROM review_items').get().count;
  const todayReviewed = db.prepare(`
    SELECT COUNT(*) as count FROM review_logs
    WHERE date(reviewed_at, 'localtime') = date(?, 'localtime')
  `).get(nowIso).count;
  const reviewDays = db.prepare(`
    SELECT DISTINCT date(reviewed_at, 'localtime') as day FROM review_logs
    WHERE date(reviewed_at, 'localtime') <= date(?, 'localtime') ORDER BY day DESC
  `).all(nowIso).map(row => row.day);
  let streakDays = 0;
  for (let i = 0; i < reviewDays.length; i++) {
    const expected = new Date(now);
    expected.setDate(expected.getDate() - i);
    const key = `${expected.getFullYear()}-${String(expected.getMonth() + 1).padStart(2, '0')}-${String(expected.getDate()).padStart(2, '0')}`;
    if (reviewDays[i] !== key) break;
    streakDays++;
  }
  const statusMap = Object.fromEntries(byStatus.map(row => [row.status, row.count]));
  const reviewedHighlights = statusMap.reviewed || 0;
  const archivedHighlights = statusMap.archived || 0;
  const masteredHighlights = statusMap.mastered || 0;
  return {
    totalHighlights: total,
    dueHighlights,
    pendingHighlights: dueHighlights,
    learningHighlights: total - reviewedHighlights - archivedHighlights - masteredHighlights,
    reviewedHighlights,
    archivedHighlights,
    masteredHighlights,
    totalVideos,
    todayReviewed,
    streakDays
  };
}

function boundsInTimezone(timezone, dateKey) {
  const modulePath = path.join(__dirname, 'dailyLearningQueries.js');
  const script = `
    const queries = require(${JSON.stringify(modulePath)});
    process.stdout.write(JSON.stringify(queries.getLocalDayBounds(${JSON.stringify(dateKey)})));
  `;
  return JSON.parse(execFileSync(process.execPath, ['-e', script], {
    env: { ...process.env, TZ: timezone, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8'
  }));
}

describe('local day boundary helpers', () => {
  it('maps local days to exact UTC half-open bounds across offsets and DST', () => {
    const shanghai = boundsInTimezone('Asia/Shanghai', '2026-03-10');
    expect(shanghai.startIso).toBe('2026-03-09T16:00:00.000Z');
    expect(shanghai.endIso).toBe('2026-03-10T16:00:00.000Z');
    expect(shanghai.indexStart).toBe('2026-03-09 16:00:00');
    expect(shanghai.indexEnd).toBe('2026-03-10T16:00:00.000Z');

    const spring = boundsInTimezone('America/New_York', '2026-03-08');
    expect(spring.startIso).toBe('2026-03-08T05:00:00.000Z');
    expect(spring.endIso).toBe('2026-03-09T04:00:00.000Z');

    const range = queries.getLocalDateRangeBounds('2026-03-08', '2026-03-10');
    expect(range.startIso).toBe(new Date(2026, 2, 8).toISOString());
    expect(range.endIso).toBe(new Date(2026, 2, 11).toISOString());
  });

  it('parses JS ISO timestamps and legacy SQLite UTC timestamps as UTC', () => {
    expect(queries.parseStoredUtcTimestamp('2026-03-10T12:34:56.789Z').toISOString())
      .toBe('2026-03-10T12:34:56.789Z');
    expect(queries.parseStoredUtcTimestamp('2026-03-10 12:34:56').toISOString())
      .toBe('2026-03-10T12:34:56.000Z');
    expect(queries.parseStoredUtcTimestamp('2026-03-10 12:34:56.123').toISOString())
      .toBe('2026-03-10T12:34:56.123Z');
    expect(queries.parseStoredUtcTimestamp('2026-03-10T12:34:56').toISOString())
      .toBe('2026-03-10T12:34:56.000Z');
    expect(queries.parseStoredUtcTimestamp('not-a-date')).toBeNull();
    expect(queries.parseStoredUtcTimestamp(null)).toBeNull();
  });

  it('validates date keys and day counts before touching the database', () => {
    expect(queries.parseLocalDateKey('2024-02-29')).toBeInstanceOf(Date);
    expect(queries.parseLocalDateKey('2025-02-29')).toBeNull();
    expect(queries.parseLocalDateKey('2026-02-30')).toBeNull();
    expect(() => queries.getLocalDayBounds('not-a-date')).toThrow(/本地日期/);
    expect(() => queries.getHighlightsByDate(null, '2026-02-30')).toThrow(/本地日期/);
    expect(() => queries.getHighlightsDailyCount(null, { days: 0 })).toThrow(/days/);
  });
});

(NativeDatabase ? describe : describe.skip)('daily learning queries with SQLite', () => {
  let db;

  beforeEach(() => {
    db = new NativeDatabase(':memory:');
    initializeDatabase(db);
  });

  afterEach(() => db.close());

  function insertHighlight(id, createdAt, options = {}) {
    const {
      videoPath = '/v.mp4',
      status = 'learning',
      nextReview = null
    } = options;
    db.prepare(`
      INSERT INTO highlights (id, video_path, original_text, status, next_review, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, videoPath, id, status, nextReview, createdAt);
  }

  function insertClip(id, highlightId, options = {}) {
    const {
      status = 'learning',
      nextReview = null,
      start = 0,
      end = 1
    } = options;
    const now = localDate(2026, 3, 10, 12).toISOString();
    db.prepare(`
      INSERT INTO clips (
        id, highlight_id, start_time, end_time, audio, saved_at,
        status, next_review, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, highlightId, start, end, Buffer.from([1]), now, status, nextReview, now, now);
  }

  function insertReview(id, highlightId, reviewedAt) {
    db.prepare(`
      INSERT INTO review_logs (id, highlight_id, reviewed_at, source)
      VALUES (?, ?, ?, 'test')
    `).run(id, highlightId, reviewedAt);
  }

  it('returns compatible zero results for an empty database', () => {
    const now = localDate(2026, 3, 10, 12);
    expect(queries.getHighlightsStats(db, now)).toEqual({
      totalHighlights: 0,
      dueHighlights: 0,
      pendingHighlights: 0,
      learningHighlights: 0,
      reviewedHighlights: 0,
      archivedHighlights: 0,
      masteredHighlights: 0,
      totalVideos: 0,
      todayReviewed: 0,
      streakDays: 0
    });
    expect(queries.getTodayHighlights(db, now)).toEqual([]);
    expect(queries.getHighlightsByDate(db, '2026-03-10')).toEqual([]);
    expect(queries.getHighlightsDailyCount(db, { days: 3 }, now)).toEqual([
      { date: '2026-03-08', count: 0 },
      { date: '2026-03-09', count: 0 },
      { date: '2026-03-10', count: 0 }
    ]);
    expect(getDailyLearningStats(db, { days: 3, endDate: '2026-03-10' })).toEqual([
      { date: '2026-03-08', count: 0, reviewed: 0, seconds: 0, clips: 0 },
      { date: '2026-03-09', count: 0, reviewed: 0, seconds: 0, clips: 0 },
      { date: '2026-03-10', count: 0, reviewed: 0, seconds: 0, clips: 0 }
    ]);
    expect(queries.getCurrentStudyPlan(db)).toBeNull();
  });

  it('matches the old local-day query for ISO, legacy SQLite, boundary and invalid timestamps', () => {
    const now = localDate(2026, 3, 10, 12);
    const dayStart = localDate(2026, 3, 10);
    const dayEnd = localDate(2026, 3, 11);
    const beforeStart = new Date(dayStart.getTime() - 1);
    const beforeEnd = new Date(dayEnd.getTime() - 1);

    insertHighlight('iso-before', beforeStart.toISOString());
    insertHighlight('legacy-before', legacyTimestamp(beforeStart));
    insertHighlight('iso-start', dayStart.toISOString());
    insertHighlight('legacy-start', legacyTimestamp(dayStart));
    insertHighlight('iso-end-minus', beforeEnd.toISOString());
    insertHighlight('legacy-end-minus', legacyTimestamp(beforeEnd));
    insertHighlight('iso-end', dayEnd.toISOString());
    insertHighlight('legacy-end', legacyTimestamp(dayEnd));
    insertHighlight('invalid-garbage', '2026-03-10 garbage');
    insertHighlight('invalid-text', 'not-a-date');
    insertHighlight('null-time', null);
    insertHighlight('yesterday', localDate(2026, 3, 9, 12).toISOString());
    insertHighlight('tomorrow', localDate(2026, 3, 11, 1).toISOString());

    const expected = db.prepare(`
      SELECT * FROM highlights
      WHERE date(created_at, 'localtime') = date(?, 'localtime')
      ORDER BY created_at DESC
    `).all(now.toISOString());
    const actual = queries.getTodayHighlights(db, now);

    expect(actual).toEqual(expected);
    expect(actual.map(row => row.id)).toEqual(expect.arrayContaining([
      'iso-start',
      'legacy-start',
      'iso-end-minus',
      'legacy-end-minus'
    ]));
    expect(actual.map(row => row.id)).not.toEqual(expect.arrayContaining([
      'iso-before',
      'legacy-before',
      'iso-end',
      'legacy-end',
      'invalid-garbage',
      'invalid-text',
      'null-time',
      'yesterday',
      'tomorrow'
    ]));
    expect(queries.getHighlightsByDate(db, '2026-03-10')).toEqual(actual);
    expect(queries.getTodayHighlights(db, new Date(dayEnd.getTime() - 1))).toEqual(actual);

    const nextDay = queries.getTodayHighlights(db, dayEnd);
    expect(nextDay.map(row => row.id)).toEqual(expect.arrayContaining(['iso-end', 'legacy-end', 'tomorrow']));
    expect(nextDay.map(row => row.id)).toHaveLength(3);
    expect(queries.getHighlightsByDate(db, '2026-03-11')).toEqual(nextDay);
  });

  it('fills daily highlight counts while excluding invalid and out-of-range timestamps', () => {
    insertHighlight('d1-iso', localDate(2026, 3, 7, 0, 0).toISOString());
    insertHighlight('d1-legacy', legacyTimestamp(localDate(2026, 3, 7, 23, 59)));
    insertHighlight('d2-iso', localDate(2026, 3, 8, 12).toISOString());
    insertHighlight('d3-invalid', '2026-03-09 garbage');
    insertHighlight('d4-legacy', legacyTimestamp(localDate(2026, 3, 10, 0, 0)));
    insertHighlight('d5-after', localDate(2026, 3, 11, 0, 0).toISOString());

    const actual = queries.getHighlightsDailyCount(
      db,
      { days: 4 },
      localDate(2026, 3, 10, 12)
    );
    expect(actual).toEqual([
      { date: '2026-03-07', count: 2 },
      { date: '2026-03-08', count: 1 },
      { date: '2026-03-09', count: 0 },
      { date: '2026-03-10', count: 1 }
    ]);

    const legacyRows = db.prepare(`
      SELECT date(created_at, 'localtime') AS date, COUNT(*) AS count
      FROM highlights
      WHERE date(created_at, 'localtime') BETWEEN ? AND ?
      GROUP BY date(created_at, 'localtime')
    `).all('2026-03-07', '2026-03-10');
    const counts = new Map(legacyRows.map(row => [row.date, row.count]));
    expect(actual).toEqual(['2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10'].map(date => ({
      date,
      count: counts.get(date) || 0
    })));
  });

  it('keeps stats identical to the old view and localtime implementation', () => {
    const now = localDate(2026, 3, 10, 12);
    insertHighlight('h-learning', now.toISOString(), { videoPath: '/a.mp4' });
    insertHighlight('h-reviewed', now.toISOString(), {
      videoPath: '/a.mp4',
      status: 'reviewed',
      nextReview: '2099-01-01T00:00:00.000Z'
    });
    insertHighlight('h-mastered', now.toISOString(), { videoPath: '/b.mp4', status: 'mastered' });
    insertHighlight('h-archived', now.toISOString(), { videoPath: '/b.mp4', status: 'archived' });
    insertHighlight('h-null-status', now.toISOString(), {
      videoPath: '/c.mp4',
      status: null,
      nextReview: 'not-a-date'
    });
    insertHighlight('h-with-clips', now.toISOString(), { videoPath: '/d.mp4' });
    insertClip('clip-reviewed', 'h-with-clips', { status: 'reviewed', start: 0, end: 1 });
    insertClip('clip-archived', 'h-with-clips', { status: 'archived', start: 1, end: 2 });

    insertReview('today-iso', 'h-learning', localDate(2026, 3, 10, 9).toISOString());
    insertReview('today-legacy', 'h-learning', legacyTimestamp(localDate(2026, 3, 10, 10)));
    insertReview('yesterday', 'h-learning', localDate(2026, 3, 9, 9).toISOString());
    insertReview('two-days', 'h-learning', localDate(2026, 3, 8, 9).toISOString());
    insertReview('future', 'h-learning', localDate(2026, 3, 11, 9).toISOString());
    insertReview('invalid', 'h-learning', 'not-a-date');

    const actual = queries.getHighlightsStats(db, now);
    expect(actual).toEqual(legacyHighlightsStats(db, now));
    expect(actual).toMatchObject({
      totalHighlights: 7,
      dueHighlights: 4,
      pendingHighlights: 4,
      learningHighlights: 2,
      reviewedHighlights: 2,
      archivedHighlights: 2,
      masteredHighlights: 1,
      totalVideos: 4,
      todayReviewed: 2,
      streakDays: 3
    });
  });

  it('extends streaks beyond the recent window without changing legacy behavior', () => {
    const now = localDate(2026, 3, 10, 12);
    insertHighlight('h-long', now.toISOString());
    for (let offset = 0; offset < 40; offset++) {
      const timestamp = localDate(2026, 3, 10 - offset, 12);
      insertReview(
        `day-${offset}`,
        'h-long',
        offset % 2 === 0 ? timestamp.toISOString() : legacyTimestamp(timestamp)
      );
    }

    const actual = queries.getHighlightsStats(db, now);
    expect(actual).toEqual(legacyHighlightsStats(db, now));
    expect(actual).toMatchObject({ todayReviewed: 1, streakDays: 40 });

    db.prepare("DELETE FROM review_logs WHERE id = 'day-0'").run();
    const withoutToday = queries.getHighlightsStats(db, now);
    expect(withoutToday).toEqual(legacyHighlightsStats(db, now));
    expect(withoutToday).toMatchObject({ todayReviewed: 0, streakDays: 0 });
  });

  it('keeps current study plan output compatible while using indexed ordering', () => {
    const createdAt = localDate(2026, 3, 1, 9).toISOString();
    const planId = Number(db.prepare(`
      INSERT INTO study_plans (plan_data, structured_plan, days, status, progress, created_at, updated_at)
      VALUES (?, ?, 7, 'active', 57, ?, ?)
    `).run('七天计划', JSON.stringify({ days: 7, tasks: ['复习'] }), createdAt, createdAt).lastInsertRowid);
    const insertCheckin = db.prepare(`
      INSERT INTO study_plan_checkins (plan_id, checkin_date, source, created_at)
      VALUES (?, ?, 'checkin', ?)
    `);
    insertCheckin.run(planId, '2026-03-09', createdAt);
    insertCheckin.run(planId, '2026-03-08', createdAt);
    insertCheckin.run(planId, '2026-03-10', createdAt);

    const actual = queries.getCurrentStudyPlan(db);
    expect(actual).toEqual(studyPlanStore.getCurrentStudyPlan(db));
    expect(actual).toMatchObject({
      id: planId,
      progress: 43,
      completedDates: ['2026-03-08', '2026-03-09', '2026-03-10'],
      structuredPlan: { days: 7, tasks: ['复习'] }
    });

    const newer = localDate(2026, 3, 2, 9).toISOString();
    db.prepare(`
      INSERT INTO study_plans (plan_data, structured_plan, days, status, progress, created_at, updated_at)
      VALUES (?, ?, 7, 'active', 140, ?, ?)
    `).run('新计划', JSON.stringify({ days: 7 }), newer, newer);
    const newerPlan = queries.getCurrentStudyPlan(db);
    expect(newerPlan).toEqual(studyPlanStore.getCurrentStudyPlan(db));
    expect(newerPlan).toMatchObject({ plan_data: '新计划', progress: 100, completedDates: [] });
  });

  it('uses timestamp indexes instead of full scans for all date-filtered learning queries', () => {
    const now = localDate(2026, 3, 10, 12);
    insertHighlight('plan-highlight', now.toISOString());
    db.prepare(`
      INSERT INTO study_plans (plan_data, structured_plan, days, status, progress, created_at, updated_at)
      VALUES ('plan', '{}', 7, 'active', 0, ?, ?)
    `).run(now.toISOString(), now.toISOString());

    const recorder = createRecordingDb(db);
    queries.getTodayHighlights(recorder, now);
    queries.getHighlightsByDate(recorder, '2026-03-10');
    queries.getHighlightsDailyCount(recorder, { days: 7 }, now);
    getDailyLearningStats(recorder, { days: 7, endDate: '2026-03-10' });
    queries.getHighlightsStats(recorder, now);
    queries.getCurrentStudyPlan(recorder);

    const explain = (call) => db.prepare(`EXPLAIN QUERY PLAN ${call.sql}`)
      .all(...call.params)
      .map(row => row.detail)
      .join('\n');

    const highlightDateCalls = recorder.calls.filter(call =>
      /FROM highlights/.test(call.sql) && /julianday\(created_at\)/.test(call.sql));
    expect(highlightDateCalls.length).toBeGreaterThanOrEqual(4);
    for (const call of highlightDateCalls) {
      const plan = explain(call);
      expect(plan).toMatch(/USING (?:COVERING )?INDEX idx_highlights_created_at/);
      expect(plan).not.toMatch(/SCAN highlights/);
      expect(call.sql).not.toMatch(/date\(created_at/);
    }

    const clipDateCalls = recorder.calls.filter(call =>
      /FROM clips/.test(call.sql) && /julianday\(created_at\)/.test(call.sql));
    expect(clipDateCalls).toHaveLength(1);
    expect(explain(clipDateCalls[0])).toMatch(/USING (?:COVERING )?INDEX idx_clips_created_at/);
    expect(explain(clipDateCalls[0])).not.toMatch(/SCAN clips/);

    const reviewDateCalls = recorder.calls.filter(call =>
      /FROM review_logs/.test(call.sql) && /julianday\(reviewed_at\)/.test(call.sql));
    expect(reviewDateCalls.length).toBeGreaterThanOrEqual(2);
    for (const call of reviewDateCalls) {
      const plan = explain(call);
      expect(plan).toMatch(/USING (?:COVERING )?INDEX idx_review_logs_reviewed_at/);
      expect(plan).not.toMatch(/SCAN review_logs/);
      expect(call.sql).not.toMatch(/date\(reviewed_at/);
    }

    const aggregateCall = recorder.calls.find(call => call.sql.includes('WITH review_item_stats'));
    expect(aggregateCall).toBeDefined();
    const aggregatePlan = explain(aggregateCall);
    expect(aggregatePlan).toMatch(/SEARCH c USING COVERING INDEX sqlite_autoindex_clips_2/);
    expect(aggregatePlan).toMatch(/SEARCH h USING INDEX sqlite_autoindex_highlights_1/);

    const planCall = recorder.calls.find(call => /FROM study_plans/.test(call.sql));
    const planDetails = explain(planCall);
    expect(planDetails).toMatch(/idx_study_plans_status_created_id/);
    expect(planDetails).not.toMatch(/USE TEMP B-TREE/);

    const checkinCall = recorder.calls.find(call => /FROM study_plan_checkins/.test(call.sql));
    expect(explain(checkinCall)).toMatch(/sqlite_autoindex_study_plan_checkins_1/);
  });
});
