const fs = require('fs');
const os = require('os');
const path = require('path');
const { initializeDatabase, SCHEMA_VERSION } = require('./database');
const { saveSentence, getSavedSentences, readSentenceAudio } = require('./sentenceAudio');
const { submitReview, getDueHighlights, getHighlightsStats } = require('./review');

/**
 * better-sqlite3 is a native module. It is compiled for Electron when the app is
 * being packaged, and jest runs on plain Node — the ABIs differ, so opening a
 * database can throw "Could not locate the bindings file" / NODE_MODULE_VERSION.
 * Skip the whole suite in that state instead of failing the build.
 * Re-enable with: npm rebuild better-sqlite3
 */
function nativeBindingAvailable() {
  try {
    const Database = require('better-sqlite3');
    const probe = new Database(':memory:');
    probe.close();
    return true;
  } catch (error) {
    // eslint-disable-next-line no-console
    console.warn(
      '[database.test] better-sqlite3 原生绑定不可用（多为 Electron/Node ABI 不一致），跳过测试。\n' +
        '如需启用：npm rebuild better-sqlite3\n' +
        `原因: ${(error && error.message ? error.message : error).toString().split('\n')[0]}`
    );
    return false;
  }
}

const d = nativeBindingAvailable() ? describe : describe.skip;

d('database initialization', () => {
  let dir;
  let dbPath;
  let db;

  beforeEach(() => {
    // Required lazily so the module-level probe above decides skip vs run.
    const Database = require('better-sqlite3');
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lep-db-test-'));
    dbPath = path.join(dir, 'userdata.db');
    db = new Database(dbPath);
  });

  afterEach(() => {
    try { db.close(); } catch (_) {}
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('is idempotent and preserves learning data across restarts', () => {
    initializeDatabase(db);
    db.prepare("INSERT INTO highlights(id, video_path, original_text, explanation) VALUES('h1', '/video.mp4', 'hello', 'cached')").run();
    db.close();

    db = new (require('better-sqlite3'))(dbPath);
    initializeDatabase(db);
    initializeDatabase(db);

    expect(db.prepare('SELECT explanation FROM highlights WHERE id = ?').get('h1').explanation).toBe('cached');
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
  });

  it('enables WAL for file databases and creates query indexes', () => {
    initializeDatabase(db);
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(row => row.name);
    expect(indexes).toEqual(expect.arrayContaining([
      'idx_highlights_video_created',
      'idx_highlights_status_review',
      'idx_highlights_last_review'
    ]));
  });

  it('additively migrates old story tables without dropping data', () => {
    db.close();
    db = new (require('better-sqlite3'))(dbPath);
    db.exec("CREATE TABLE stories(id INTEGER PRIMARY KEY, body_en TEXT NOT NULL)");
    db.prepare("INSERT INTO stories(id, body_en) VALUES(1, 'old story')").run();

    initializeDatabase(db);
    const columns = db.prepare('PRAGMA table_info(stories)').all().map(row => row.name);
    expect(columns).toContain('chat_model');
    expect(db.prepare('SELECT body_en, created_at FROM stories WHERE id=1').get())
      .toEqual({ body_en: 'old story', created_at: null });
  });

  it('stores sentence audio across restarts and keeps it separate from later highlight queries', () => {
    initializeDatabase(db);
    db.prepare("INSERT INTO highlights(id, video_path, original_text, explanation, query_count) VALUES('h1', '/movie.mp4', 'Hello.', 'existing explanation', 4)").run();
    const audio = Buffer.alloc(512, 42).toString('base64');
    const sentence = saveSentence(db, { videoPath: '/movie.mp4', start: 2, end: 4, text: 'Hello.', audioBase64: audio });
    expect(sentence.id).toBe('h1');
    db.prepare('UPDATE highlights SET start_time = 30 WHERE id = ?').run('h1');
    db.close();

    db = new (require('better-sqlite3'))(dbPath);
    initializeDatabase(db);
    expect(getSavedSentences(db)).toEqual([sentence]);
    expect(readSentenceAudio(db, 'h1')).toBe(audio);
    expect(db.prepare('SELECT explanation, query_count FROM highlights WHERE id = ?').get('h1')).toEqual({ explanation: 'existing explanation', query_count: 4 });
    db.prepare('DELETE FROM highlights WHERE id = ?').run('h1');
    expect(getSavedSentences(db)).toEqual([]);
  });

  it('keeps repeated text in separate clips and updates only the selected recording and its own schedule', () => {
    initializeDatabase(db);
    const audio1 = Buffer.alloc(512, 1).toString('base64');
    const audio2 = Buffer.alloc(512, 2).toString('base64');
    const text = 'I see.';
    const a = saveSentence(db, { videoPath: '/movie.mp4', start: 1, end: 3, text, audioBase64: audio1 });
    const b = saveSentence(db, { videoPath: '/movie.mp4', start: 20, end: 22, text, audioBase64: audio2 });
    expect(a.id).not.toBe(b.id);
    expect(getSavedSentences(db)).toHaveLength(2);
    expect(getDueHighlights(db).map(card => card.id).sort()).toEqual([a.id, b.id].sort());
    expect(getHighlightsStats(db).dueHighlights).toBe(2);
    expect(submitReview(db, a.id, 2).success).toBe(true);
    expect(getDueHighlights(db).map(card => card.id)).toEqual([b.id]);
    const before = db.prepare('SELECT repetitions, next_review FROM clips WHERE id = ?').get(a.id);
    const updatedAudio = Buffer.alloc(512, 3).toString('base64');
    const updated = saveSentence(db, { id: a.id, videoPath: a.videoPath, start: 1, end: 3.5, text, audioBase64: updatedAudio });
    expect(updated.id).toBe(a.id);
    expect(readSentenceAudio(db, a.id)).toBe(updatedAudio);
    expect(readSentenceAudio(db, b.id)).toBe(audio2);
    expect(db.prepare('SELECT repetitions, next_review FROM clips WHERE id = ?').get(a.id)).toEqual(before);
    expect(db.prepare('SELECT repetitions FROM clips WHERE id = ?').get(b.id).repetitions).toBe(0);
    expect(db.prepare('SELECT clip_id FROM review_logs').all()).toEqual([{ clip_id: a.id }]);
  });

  it('maps legacy sentence audio and its schedule into an independent clip once', () => {
    initializeDatabase(db);
    db.pragma('user_version = 2');
    db.prepare(`INSERT INTO highlights (id, video_path, original_text, status, ease, interval, repetitions, next_review, last_review)
      VALUES ('legacy', '/movie.mp4', 'Old sentence.', 'reviewed', 2.3, 6, 2, '2099-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`).run();
    const audio = Buffer.alloc(512, 7);
    db.prepare('INSERT INTO sentence_audio (highlight_id, start_time, end_time, audio, saved_at) VALUES (?, ?, ?, ?, ?)')
      .run('legacy', 5, 7, audio, '2026-01-01T00:00:00.000Z');
    initializeDatabase(db);
    initializeDatabase(db);
    expect(getSavedSentences(db)).toHaveLength(1);
    expect(readSentenceAudio(db, 'legacy')).toBe(audio.toString('base64'));
    expect(db.prepare('SELECT status, ease, interval, repetitions, next_review FROM clips WHERE id = ?').get('legacy'))
      .toEqual({ status: 'reviewed', ease: 2.3, interval: 6, repetitions: 2, next_review: '2099-01-01T00:00:00.000Z' });
    expect(db.prepare('SELECT clip_id, source FROM review_logs').all()).toEqual([{ clip_id: 'legacy', source: 'legacy' }]);
  });

  it('rolls back scheduling if the review log cannot be saved', () => {
    initializeDatabase(db);
    db.prepare("INSERT INTO highlights(id, video_path, original_text) VALUES('a', '/movie.mp4', 'hello')").run();
    db.exec("CREATE TRIGGER fail_review BEFORE INSERT ON review_logs BEGIN SELECT RAISE(ABORT, 'log failure'); END");
    expect(() => submitReview(db, 'a', 2)).toThrow('log failure');
    expect(db.prepare('SELECT repetitions, next_review, last_review FROM highlights WHERE id = ?').get('a'))
      .toEqual({ repetitions: 0, next_review: null, last_review: null });
    expect(getDueHighlights(db).map(card => card.id)).toEqual(['a']);
  });

  it('falls back to DELETE mode and logs when WAL fails', () => {
    const originalPragma = db.pragma.bind(db);
    const statements = [];
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const pragmaSpy = jest.spyOn(db, 'pragma').mockImplementation((statement, options) => {
      statements.push(statement);
      if (/journal_mode\s*=\s*WAL/i.test(statement)) {
        throw new Error('SQLITE_READONLY: readonly database');
      }
      return originalPragma(statement, options);
    });

    try {
      expect(() => initializeDatabase(db)).not.toThrow();
    } finally {
      pragmaSpy.mockRestore();
    }

    expect(statements.some(statement => /journal_mode\s*=\s*DELETE/i.test(statement))).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('WAL'), expect.stringContaining('SQLITE_READONLY'));
    warn.mockRestore();
    expect(db.pragma('journal_mode', { simple: true })).toBe('delete');
  });

  it('rolls back and leaves no open transaction when a schema step fails', () => {
    const originalExec = db.exec.bind(db);
    const execSpy = jest.spyOn(db, 'exec').mockImplementation((sql) => {
      if (sql.includes('CREATE INDEX IF NOT EXISTS idx_highlights_next_review')) {
        throw new Error('simulated schema failure');
      }
      return originalExec(sql);
    });

    try {
      expect(() => initializeDatabase(db)).toThrow('simulated schema failure');
    } finally {
      execSpy.mockRestore();
    }

    expect(db.inTransaction).toBe(false);
    expect(db.pragma('user_version', { simple: true })).toBe(0);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name);
    expect(tables).not.toContain('highlights');
    expect(() => db.close()).not.toThrow();
  });
});
