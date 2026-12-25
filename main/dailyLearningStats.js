const { localDateKey } = require('./learningTime');
const {
  getLocalDateRangeBounds,
  countTimestampsByLocalDate
} = require('./dailyLearningQueries');

const DEFAULT_DAYS = 7;
const MAX_DAYS = 90;

function parseEndDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error('endDate 必须是有效的 YYYY-MM-DD 日期');
  }

  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(0);
  // setFullYear avoids Date's special handling of years 00-99.
  parsed.setFullYear(year, month - 1, day);
  parsed.setHours(0, 0, 0, 0);
  if (parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) {
    throw new Error('endDate 必须是有效的 YYYY-MM-DD 日期');
  }
  return parsed;
}

/**
 * Aggregate the canonical learning stores by local calendar day.
 * Timestamp columns store UTC (both JS ISO strings and legacy SQLite datetime
 * strings). Convert the requested local days to UTC bounds so SQLite can use
 * the raw timestamp indexes, then bucket matching rows by local calendar day.
 */
function getDailyLearningStats(db, options = {}) {
  const { days = DEFAULT_DAYS, endDate } = options || {};
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) {
    throw new Error(`days 必须是 1 到 ${MAX_DAYS} 之间的整数`);
  }

  const end = endDate === undefined ? new Date() : parseEndDate(endDate);
  const start = new Date(end);
  start.setDate(start.getDate() - (days - 1));
  const startDate = localDateKey(start);
  const endKey = localDateKey(end);

  const byDate = new Map();
  const cursor = new Date(start);
  for (let i = 0; i < days; i++) {
    const date = localDateKey(cursor);
    byDate.set(date, { date, count: 0, reviewed: 0, seconds: 0, clips: 0 });
    cursor.setDate(cursor.getDate() + 1);
  }

  const bounds = getLocalDateRangeBounds(start, end);

  const highlightCounts = countTimestampsByLocalDate(db, 'highlights', bounds);
  for (const [date, count] of highlightCounts) {
    const stat = byDate.get(date);
    if (stat) stat.count = count;
  }

  const reviewCounts = countTimestampsByLocalDate(db, 'review_logs', bounds);
  for (const [date, reviewed] of reviewCounts) {
    const stat = byDate.get(date);
    if (stat) stat.reviewed = reviewed;
  }

  const usageRows = db.prepare(`
    SELECT date, session_time
    FROM daily_usage
    WHERE date BETWEEN ? AND ?
  `).all(startDate, endKey);
  for (const row of usageRows) {
    const stat = byDate.get(row.date);
    if (stat) stat.seconds = row.session_time ?? 0;
  }

  const clipCounts = countTimestampsByLocalDate(db, 'clips', bounds);
  for (const [date, clips] of clipCounts) {
    const stat = byDate.get(date);
    if (stat) stat.clips = clips;
  }

  return Array.from(byDate.values());
}

module.exports = { getDailyLearningStats };
