const { randomUUID } = require('crypto');
const { calculateSM2, nextReviewStatus } = require('./srs');

// Accept UTC ISO strings and the older SQLite UTC datetime representation.
// Invalid or missing schedules are treated as unscheduled so they can recover
// through the next review. All three entry points use this same condition.
const DUE_CONDITION = `
  (h.status IS NULL OR h.status != 'archived')
  AND (julianday(h.next_review) IS NULL OR julianday(h.next_review) <= julianday(?))
`;

function getDueHighlights(db, { limit = 20, status, excludeStatus } = {}) {
  const now = new Date().toISOString();
  let sql = `
    SELECT h.* FROM review_items h WHERE ${DUE_CONDITION}`;
  const params = [now];
  if (status) {
    sql += ' AND h.status = ?';
    params.push(status);
  }
  if (excludeStatus && excludeStatus !== 'archived') {
    sql += ' AND (h.status IS NULL OR h.status != ?)';
    params.push(excludeStatus);
  }
  sql += ' ORDER BY julianday(h.next_review) ASC NULLS FIRST, h.created_at ASC, h.id ASC LIMIT ?';
  params.push(Math.max(0, Math.floor(Number(limit) || 0)));
  return db.prepare(sql).all(...params);
}

function schedule(row) {
  return {
    ease: row.ease,
    interval: row.interval,
    repetitions: row.repetitions,
    next_review: row.next_review,
    status: row.status
  };
}

function submitReview(db, id, quality) {
  if (!id) return { error: 'id is required' };
  if (!Number.isInteger(quality) || quality < 0 || quality > 3) return { error: 'quality must be an integer from 0 to 3' };

  return db.transaction(() => {
    const clip = db.prepare('SELECT * FROM clips WHERE id = ?').get(id);
    const highlight = clip || db.prepare('SELECT * FROM highlights WHERE id = ?').get(id);
    if (!highlight) return { error: 'Highlight not found' };
    const srs = calculateSM2(highlight, quality);
    const status = nextReviewStatus(highlight.status, quality, srs.repetitions, srs.interval);
    const now = new Date().toISOString();

    db.prepare(`
      UPDATE ${clip ? 'clips' : 'highlights'} SET ease = ?, interval = ?, repetitions = ?, next_review = ?, status = ?,
        last_review = ?, updated_at = ? WHERE id = ?
    `).run(srs.ease, srs.interval, srs.repetitions, srs.next_review, status, now, now, id);
    db.prepare(`
      INSERT INTO review_logs (id, highlight_id, clip_id, reviewed_at, quality, before_srs, after_srs, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'review')
    `).run(randomUUID(), clip ? clip.highlight_id : id, clip?.id ?? null, now, quality, JSON.stringify(schedule(highlight)), JSON.stringify({ ...srs, status }));
    return { success: true, srs_data: srs, status };
  })();
}

function getHighlightsStats(db) {
  const now = new Date().toISOString();
  const total = db.prepare('SELECT COUNT(*) as count FROM review_items').get().count;
  const dueHighlights = db.prepare(`SELECT COUNT(*) as count FROM review_items h WHERE ${DUE_CONDITION}`).get(now).count;
  const byStatus = db.prepare('SELECT status, COUNT(*) as count FROM review_items GROUP BY status').all();
  const totalVideos = db.prepare('SELECT COUNT(DISTINCT video_path) as count FROM review_items').get().count;
  const todayReviewed = db.prepare(`
    SELECT COUNT(*) as count FROM review_logs
    WHERE date(reviewed_at, 'localtime') = date(?, 'localtime')
  `).get(now).count;
  const reviewDays = db.prepare(`
    SELECT DISTINCT date(reviewed_at, 'localtime') as day FROM review_logs
    WHERE date(reviewed_at, 'localtime') <= date(?, 'localtime') ORDER BY day DESC
  `).all(now).map(row => row.day);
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

module.exports = { getDueHighlights, submitReview, getHighlightsStats };
