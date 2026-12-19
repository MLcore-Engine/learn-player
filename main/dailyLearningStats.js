const { localDateKey } = require('./learningTime');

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
 * Timestamp columns are UTC ISO strings, so SQLite's localtime modifier keeps
 * them aligned with daily_usage.date, which is already stored as a local key.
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

  const highlightRows = db.prepare(`
    SELECT date(created_at, 'localtime') AS date, COUNT(*) AS count
    FROM highlights
    WHERE date(created_at, 'localtime') BETWEEN ? AND ?
    GROUP BY date(created_at, 'localtime')
  `).all(startDate, endKey);
  for (const row of highlightRows) {
    const stat = byDate.get(row.date);
    if (stat) stat.count = row.count;
  }

  const reviewRows = db.prepare(`
    SELECT date(reviewed_at, 'localtime') AS date, COUNT(*) AS reviewed
    FROM review_logs
    WHERE date(reviewed_at, 'localtime') BETWEEN ? AND ?
    GROUP BY date(reviewed_at, 'localtime')
  `).all(startDate, endKey);
  for (const row of reviewRows) {
    const stat = byDate.get(row.date);
    if (stat) stat.reviewed = row.reviewed;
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

  const clipRows = db.prepare(`
    SELECT date(created_at, 'localtime') AS date, COUNT(*) AS clips
    FROM clips
    WHERE date(created_at, 'localtime') BETWEEN ? AND ?
    GROUP BY date(created_at, 'localtime')
  `).all(startDate, endKey);
  for (const row of clipRows) {
    const stat = byDate.get(row.date);
    if (stat) stat.clips = row.clips;
  }

  return Array.from(byDate.values());
}

module.exports = { getDailyLearningStats };
