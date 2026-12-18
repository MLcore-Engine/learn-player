const fs = require('fs');
const os = require('os');
const path = require('path');
const { initializeDatabase, SCHEMA_VERSION } = require('./database');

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
    expect(db.prepare('SELECT body_en FROM stories WHERE id=1').get().body_en).toBe('old story');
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
