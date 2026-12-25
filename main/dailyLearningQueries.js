const { localDateKey } = require('./learningTime');
const { calcPlanProgress } = require('./studyPlanProgress');

const STREAK_WINDOW_DAYS = 32;
const TIMESTAMP_SOURCES = {
  highlights: 'created_at',
  review_logs: 'reviewed_at',
  clips: 'created_at'
};

function parseLocalDateKey(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(2000, 0, 1, 0, 0, 0, 0);
  date.setFullYear(year, month - 1, day);
  date.setHours(0, 0, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
}

/**
 * Parse timestamps persisted by this app and older SQLite defaults.
 * SQLite's datetime('now') omits the timezone designator, so normalize that
 * UTC space-separated form before handing it to Date. Invalid values return
 * null and are ignored by aggregate queries.
 */
function parseStoredUtcTimestamp(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  let normalized = trimmed;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(normalized)) {
    normalized = normalized.replace(' ', 'T');
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(normalized) && !hasZone) {
    normalized += 'Z';
  }

  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function localDateKeyForStoredTimestamp(value) {
  const parsed = parseStoredUtcTimestamp(value);
  return parsed ? localDateKey(parsed) : null;
}

function timestampSource(source) {
  if (!Object.prototype.hasOwnProperty.call(TIMESTAMP_SOURCES, source)) {
    throw new Error('无效的时间戳来源');
  }
  return TIMESTAMP_SOURCES[source];
}

function countTimestampsByLocalDate(db, source, bounds) {
  const column = timestampSource(source);
  const rows = db.prepare(`
    SELECT ${column} FROM ${source}
    WHERE ${timestampRangeSql(column)}
  `).all(...timestampRangeParams(bounds));
  const counts = new Map();
  for (const row of rows) {
    const date = localDateKeyForStoredTimestamp(row[column]);
    if (date) counts.set(date, (counts.get(date) || 0) + 1);
  }
  return counts;
}

function countTimestampsBeforeLocalDate(db, source, upperIso) {
  const column = timestampSource(source);
  const rows = db.prepare(`
    SELECT ${column} FROM ${source}
    WHERE ${timestampBeforeSql(column)}
  `).all(...timestampBeforeParams(upperIso));
  const counts = new Map();
  for (const row of rows) {
    const date = localDateKeyForStoredTimestamp(row[column]);
    if (date) counts.set(date, (counts.get(date) || 0) + 1);
  }
  return counts;
}

function toLocalDayStart(value) {
  if (typeof value === 'string') {
    const date = parseLocalDateKey(value);
    if (!date) throw new Error('无效的本地日期');
    return date;
  }
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new Error('无效的本地日期');
  }
  const date = new Date(value.getTime());
  date.setHours(0, 0, 0, 0);
  return date;
}

function addLocalDays(date, amount) {
  const next = new Date(date.getTime());
  next.setDate(next.getDate() + amount);
  next.setHours(0, 0, 0, 0);
  return next;
}

function createTimestampBounds(start, end) {
  const startIso = start.toISOString();
  const endIso = end.toISOString();
  return {
    dateKey: localDateKey(start),
    start,
    end,
    startIso,
    endIso,
    // SQLite's datetime('now') writes a space while JS toISOString writes 'T'.
    // At the same UTC instant the space form sorts first. This pair is therefore
    // a lexical superset for both persisted formats; julianday enforces the
    // exact UTC half-open interval and rejects malformed timestamps.
    indexStart: startIso.slice(0, 19).replace('T', ' '),
    indexEnd: endIso
  };
}

function getLocalDayBounds(value) {
  const start = toLocalDayStart(value);
  return createTimestampBounds(start, addLocalDays(start, 1));
}

function getLocalDateRangeBounds(startValue, endValue) {
  const start = toLocalDayStart(startValue);
  const end = addLocalDays(toLocalDayStart(endValue), 1);
  return createTimestampBounds(start, end);
}

function timestampRangeSql(column) {
  return `(${column} >= ? AND ${column} < ? AND julianday(${column}) >= julianday(?) AND julianday(${column}) < julianday(?))`;
}

function timestampRangeParams(bounds) {
  return [bounds.indexStart, bounds.indexEnd, bounds.startIso, bounds.endIso];
}

function timestampBeforeSql(column) {
  return `(${column} < ? AND julianday(${column}) < julianday(?))`;
}

function timestampBeforeParams(upperIso) {
  return [upperIso, upperIso];
}

function queryHighlightsInRange(db, bounds) {
  return db.prepare(`
    SELECT * FROM highlights
    WHERE ${timestampRangeSql('created_at')}
    ORDER BY created_at DESC
  `).all(...timestampRangeParams(bounds));
}

function getTodayHighlights(db, now = new Date()) {
  return queryHighlightsInRange(db, getLocalDayBounds(now));
}

function getHighlightsByDate(db, dateKey) {
  return queryHighlightsInRange(db, getLocalDayBounds(dateKey));
}

function getHighlightsDailyCount(db, options = {}, now = new Date()) {
  const { days = 7 } = options || {};
  const normalizedDays = Number(days);
  if (!Number.isInteger(normalizedDays) || normalizedDays < 1) {
    throw new Error('days 必须是正整数');
  }

  const today = getLocalDayBounds(now);
  const start = addLocalDays(today.start, -(normalizedDays - 1));
  const bounds = createTimestampBounds(start, today.end);
  const counts = countTimestampsByLocalDate(db, 'highlights', bounds);
  const result = [];
  let cursor = new Date(start.getTime());
  for (let i = 0; i < normalizedDays; i++) {
    const key = localDateKey(cursor);
    result.push({ date: key, count: counts.get(key) || 0 });
    cursor = addLocalDays(cursor, 1);
  }
  return result;
}

function getReviewStats(db, now) {
  const today = getLocalDayBounds(now);
  const windowStart = addLocalDays(today.start, -(STREAK_WINDOW_DAYS - 1));
  const windowBounds = createTimestampBounds(windowStart, today.end);
  const counts = countTimestampsByLocalDate(db, 'review_logs', windowBounds);
  const todayReviewed = counts.get(today.dateKey) || 0;

  let streakDays = 0;
  let cursor = new Date(today.start.getTime());
  while (streakDays < STREAK_WINDOW_DAYS) {
    if (!counts.has(localDateKey(cursor))) break;
    streakDays++;
    cursor = addLocalDays(cursor, -1);
  }

  // Long streaks are rare; only then read days older than the recent window.
  if (streakDays === STREAK_WINDOW_DAYS) {
    const olderCounts = countTimestampsBeforeLocalDate(
      db,
      'review_logs',
      windowBounds.startIso
    );
    while (olderCounts.has(localDateKey(cursor))) {
      streakDays++;
      cursor = addLocalDays(cursor, -1);
    }
  }

  return { todayReviewed, streakDays };
}

function getHighlightsStats(db, now = new Date()) {
  const nowIso = now.toISOString();
  const itemStats = db.prepare(`
    WITH review_item_stats AS (
      SELECT h.video_path AS video_path, h.status AS status, h.next_review AS next_review
      FROM highlights h
      WHERE NOT EXISTS (SELECT 1 FROM clips c WHERE c.highlight_id = h.id)
      UNION ALL
      SELECT h.video_path AS video_path, c.status AS status, c.next_review AS next_review
      FROM clips c
      JOIN highlights h ON h.id = c.highlight_id
    )
    SELECT
      COUNT(*) AS total,
      COUNT(DISTINCT video_path) AS totalVideos,
      COALESCE(SUM(CASE WHEN status = 'reviewed' THEN 1 ELSE 0 END), 0) AS reviewed,
      COALESCE(SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END), 0) AS archived,
      COALESCE(SUM(CASE WHEN status = 'mastered' THEN 1 ELSE 0 END), 0) AS mastered,
      COALESCE(SUM(CASE WHEN (status IS NULL OR status != 'archived')
        AND (julianday(next_review) IS NULL OR julianday(next_review) <= julianday(?))
        THEN 1 ELSE 0 END), 0) AS due
    FROM review_item_stats
  `).get(nowIso);

  const { todayReviewed, streakDays } = getReviewStats(db, now);
  const total = itemStats.total || 0;
  const dueHighlights = itemStats.due || 0;
  const reviewedHighlights = itemStats.reviewed || 0;
  const archivedHighlights = itemStats.archived || 0;
  const masteredHighlights = itemStats.mastered || 0;

  return {
    totalHighlights: total,
    dueHighlights,
    pendingHighlights: dueHighlights,
    learningHighlights: total - reviewedHighlights - archivedHighlights - masteredHighlights,
    reviewedHighlights,
    archivedHighlights,
    masteredHighlights,
    totalVideos: itemStats.totalVideos || 0,
    todayReviewed,
    streakDays
  };
}

// Mirrors studyPlanStore.getCurrentStudyPlan's payload while using the
// composite active-plan index for the polling read path.
function getCurrentStudyPlan(db) {
  // The row itself is the API payload, so SELECT * preserves existing columns.
  const plan = db.prepare(`
    SELECT * FROM study_plans
    WHERE status = 'active'
    ORDER BY created_at DESC, id DESC
    LIMIT 1
  `).get();
  if (!plan) return null;

  const completedDates = db.prepare(`
    SELECT checkin_date FROM study_plan_checkins
    WHERE plan_id = ? ORDER BY checkin_date
  `).all(plan.id).map(row => row.checkin_date);

  return {
    ...plan,
    // 没有任何日期记录时兼容旧 progress；一旦有真实打卡就只按日期计算。
    progress: completedDates.length > 0
      ? calcPlanProgress(completedDates, plan.days)
      : Math.min(Math.max(plan.progress ?? 0, 0), 100),
    completedDates,
    structuredPlan: plan.structured_plan ? JSON.parse(plan.structured_plan) : null
  };
}

module.exports = {
  parseLocalDateKey,
  parseStoredUtcTimestamp,
  getLocalDayBounds,
  getLocalDateRangeBounds,
  timestampRangeSql,
  timestampRangeParams,
  countTimestampsByLocalDate,
  getTodayHighlights,
  getHighlightsByDate,
  getHighlightsDailyCount,
  getHighlightsStats,
  getCurrentStudyPlan
};
