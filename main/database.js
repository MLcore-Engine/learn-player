/**
 * Idempotent SQLite schema management.
 * Never drops user tables: startup must be safe for existing learning data.
 */
const SCHEMA_VERSION = 1;

function enableJournalMode(db) {
  try {
    const result = db.pragma('journal_mode = WAL');
    const current = Array.isArray(result) ? result[0]?.journal_mode : result;
    if (typeof current === 'string') {
      const mode = current.toLowerCase();
      if (mode !== 'wal' && mode !== 'memory') {
        console.warn(`【数据库】WAL 模式未生效（当前 ${current}），降级为 DELETE 模式`);
        try {
          db.pragma('journal_mode = DELETE');
        } catch (fallbackError) {
          console.warn('【数据库】降级 DELETE 模式失败:', fallbackError.message);
        }
      }
    }
  } catch (error) {
    console.warn('【数据库】启用 WAL 失败，降级为 DELETE 模式:', error.message);
    try {
      db.pragma('journal_mode = DELETE');
    } catch (fallbackError) {
      console.warn('【数据库】降级 DELETE 模式失败:', fallbackError.message);
    }
  }
}

function initializeDatabase(db) {
  enableJournalMode(db);
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');

  const migrate = db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS global_usage (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        total_time INTEGER NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS daily_usage (
        date TEXT PRIMARY KEY,
        session_time INTEGER NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS video_progress (
        video_id TEXT PRIMARY KEY,
        last_position INTEGER,
        last_watched TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS highlights (
        id TEXT PRIMARY KEY,
        video_path TEXT NOT NULL DEFAULT '',
        video_title TEXT,
        start_time REAL,
        end_time REAL,
        original_text TEXT NOT NULL,
        context_before TEXT,
        context_after TEXT,
        explanation TEXT,
        user_note TEXT,
        language TEXT,
        status TEXT DEFAULT 'learning',
        ease REAL DEFAULT 2.5,
        interval INTEGER DEFAULT 0,
        repetitions INTEGER DEFAULT 0,
        next_review TEXT,
        last_review TEXT,
        query_count INTEGER DEFAULT 1,
        last_queried_at TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now')),
        UNIQUE(video_path, original_text)
      );
      CREATE TABLE IF NOT EXISTS study_plans (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plan_data TEXT NOT NULL,
        structured_plan TEXT,
        days INTEGER DEFAULT 7,
        status TEXT DEFAULT 'active',
        progress INTEGER DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS stories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT,
        body_en TEXT NOT NULL,
        body_zh TEXT,
        vocab_words TEXT,
        style TEXT,
        difficulty TEXT,
        model TEXT,
        chat_model TEXT,
        voice TEXT,
        audio_path TEXT,
        audio_size INTEGER,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Additive migrations only; inspect columns instead of swallowing every error.
    const storyColumns = new Set(db.prepare('PRAGMA table_info(stories)').all().map(row => row.name));
    const storyMigrations = {
      title: 'TEXT', body_zh: 'TEXT', vocab_words: 'TEXT', style: 'TEXT',
      difficulty: 'TEXT', model: 'TEXT', chat_model: 'TEXT', voice: 'TEXT',
      audio_path: 'TEXT', audio_size: 'INTEGER', created_at: 'TEXT'
    };
    for (const [column, definition] of Object.entries(storyMigrations)) {
      if (!storyColumns.has(column)) {
        db.exec(`ALTER TABLE stories ADD COLUMN ${column} ${definition}`);
      }
    }

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_highlights_next_review ON highlights(next_review);
      CREATE INDEX IF NOT EXISTS idx_highlights_status ON highlights(status);
      CREATE INDEX IF NOT EXISTS idx_highlights_created_at ON highlights(created_at);
      CREATE INDEX IF NOT EXISTS idx_highlights_video_created ON highlights(video_path, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_highlights_status_review ON highlights(status, next_review);
      CREATE INDEX IF NOT EXISTS idx_highlights_last_review ON highlights(last_review);
      CREATE INDEX IF NOT EXISTS idx_study_plans_status ON study_plans(status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_stories_created_at ON stories(created_at DESC);
    `);

    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  });

  migrate();
  return { schemaVersion: SCHEMA_VERSION };
}

module.exports = { initializeDatabase, SCHEMA_VERSION };
