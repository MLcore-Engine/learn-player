/** Store each graded attempt, including retries, without altering review schedules. */
function initializeDictationStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS dictation_attempts (
      practice_id TEXT NOT NULL,
      attempt_number INTEGER NOT NULL CHECK(attempt_number >= 1),
      attempt_kind TEXT NOT NULL CHECK(attempt_kind IN ('first', 'retry')),
      clip_id TEXT REFERENCES clips(id) ON DELETE SET NULL,
      video_path TEXT NOT NULL,
      start_time REAL NOT NULL,
      end_time REAL NOT NULL CHECK(end_time > start_time),
      reference_text TEXT NOT NULL,
      answer_text TEXT NOT NULL,
      correct_count INTEGER NOT NULL CHECK(correct_count >= 0),
      reference_count INTEGER NOT NULL CHECK(reference_count > 0),
      accuracy REAL NOT NULL CHECK(accuracy BETWEEN 0 AND 100),
      replay_count INTEGER NOT NULL CHECK(replay_count >= 0),
      elapsed_ms INTEGER NOT NULL CHECK(elapsed_ms >= 0),
      created_at TEXT NOT NULL,
      PRIMARY KEY (practice_id, attempt_number)
    );
    CREATE INDEX IF NOT EXISTS idx_dictation_attempts_created_at ON dictation_attempts(created_at);
    CREATE INDEX IF NOT EXISTS idx_dictation_attempts_clip ON dictation_attempts(clip_id);
  `);
}

function saveDictationAttempt(db, attempt) {
  const {
    practiceId, attemptNumber, attemptKind, clipId = null, videoPath, start, end, referenceText,
    answerText, correctCount, referenceCount, accuracy, replayCount, elapsedMs
  } = attempt || {};
  if (typeof practiceId !== 'string' || !practiceId || practiceId.length > 128
    || !Number.isSafeInteger(attemptNumber) || attemptNumber < 1
    || !['first', 'retry'].includes(attemptKind) || (attemptKind === 'first' && attemptNumber !== 1)
    || typeof videoPath !== 'string' || !videoPath
    || !Number.isFinite(start) || start < 0 || !Number.isFinite(end) || end <= start
    || typeof referenceText !== 'string' || !referenceText.trim() || referenceText.length > 20000
    || typeof answerText !== 'string' || answerText.length > 20000
    || !Number.isSafeInteger(referenceCount) || referenceCount < 1
    || !Number.isSafeInteger(correctCount) || correctCount < 0 || correctCount > referenceCount
    || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100
    || !Number.isSafeInteger(replayCount) || replayCount < 0
    || !Number.isSafeInteger(elapsedMs) || elapsedMs < 0
    || (clipId !== null && (typeof clipId !== 'string' || !clipId))) {
    throw new Error('听写记录无效');
  }

  return db.transaction(() => {
    const previous = db.prepare(`SELECT * FROM dictation_attempts
      WHERE practice_id = ? AND attempt_number = ?`).get(practiceId, attemptNumber);
    if (previous) {
      // A retry after an uncertain IPC response must preserve the original grade.
      if (previous.video_path !== videoPath || previous.start_time !== start || previous.end_time !== end
        || previous.reference_text !== referenceText || previous.answer_text !== answerText
        || previous.correct_count !== correctCount || previous.reference_count !== referenceCount
        || previous.accuracy !== accuracy || previous.replay_count !== replayCount
        || previous.attempt_kind !== attemptKind || previous.elapsed_ms !== elapsedMs) {
        throw new Error('这次听写已保存，请重新开始练习');
      }
      return;
    }
    const existingClip = clipId ? db.prepare('SELECT id FROM clips WHERE id = ?').get(clipId) : null;
    db.prepare(`INSERT INTO dictation_attempts (
      practice_id, attempt_number, attempt_kind, clip_id, video_path, start_time, end_time,
      reference_text, answer_text, correct_count, reference_count, accuracy, replay_count, elapsed_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      practiceId, attemptNumber, attemptKind, existingClip?.id || null, videoPath, start, end,
      referenceText, answerText, correctCount, referenceCount, accuracy, replayCount, elapsedMs, new Date().toISOString()
    );
  })();
}

module.exports = { initializeDictationStore, saveDictationAttempt };
