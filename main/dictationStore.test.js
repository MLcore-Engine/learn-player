/** @jest-environment node */
const { initializeDatabase } = require('./database');
const { saveDictationAttempt } = require('./dictationStore');

let Database;
try {
  Database = require('better-sqlite3');
  new Database(':memory:').close();
} catch (_) { Database = null; }

(Database ? describe : describe.skip)('dictation attempt history', () => {
  let db;
  const attempt = {
    practiceId: 'practice-1', attemptNumber: 1, attemptKind: 'first', videoPath: '/video.mp4', start: 2, end: 5,
    referenceText: 'I should have told you about it.', answerText: 'I should told you about it.',
    correctCount: 6, referenceCount: 7, accuracy: 85.7, replayCount: 2, elapsedMs: 12000
  };

  beforeEach(() => {
    db = new Database(':memory:');
    initializeDatabase(db);
  });

  afterEach(() => db.close());

  it('keeps first answer and subsequent retries, and ignores duplicate delivery', () => {
    saveDictationAttempt(db, attempt);
    saveDictationAttempt(db, attempt);
    saveDictationAttempt(db, {
      ...attempt, attemptNumber: 2, attemptKind: 'retry', answerText: attempt.referenceText,
      correctCount: 7, accuracy: 100, replayCount: 1
    });
    initializeDatabase(db);
    const rows = db.prepare('SELECT * FROM dictation_attempts ORDER BY attempt_number').all();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ answer_text: attempt.answerText, accuracy: 85.7, replay_count: 2 });
    expect(rows[1]).toMatchObject({ answer_text: attempt.referenceText, accuracy: 100, attempt_number: 2 });
    expect(() => saveDictationAttempt(db, { ...attempt, answerText: 'Different answer' })).toThrow();
  });

  it('validates grade and permits practice without a saved clip', () => {
    expect(() => saveDictationAttempt(db, { ...attempt, correctCount: 8 })).toThrow();
    saveDictationAttempt(db, { ...attempt, clipId: 'no-longer-saved' });
    expect(db.prepare('SELECT clip_id FROM dictation_attempts').get().clip_id).toBeNull();
  });
});
