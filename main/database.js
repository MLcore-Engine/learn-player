/**
 * Idempotent SQLite schema management.
 * Never drops user tables: startup must be safe for existing learning data.
 */
const SCHEMA_VERSION = 7;
const { formatLocalDate, parseLocalDate, addLocalDays } = require('./studyPlanProgress');
const { initializeDictationStore } = require('./dictationStore');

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
  const previousVersion = db.pragma('user_version', { simple: true });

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
      CREATE TABLE IF NOT EXISTS learning_events (
        id TEXT PRIMARY KEY,
        media_type TEXT NOT NULL,
        video_path TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT NOT NULL,
        duration_seconds REAL NOT NULL CHECK(duration_seconds >= 0)
      );
      CREATE TABLE IF NOT EXISTS video_relocations (
        original_path TEXT PRIMARY KEY,
        current_path TEXT NOT NULL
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
      -- Explanation variants are not learning cards. Legacy highlights are
      -- intentionally not copied here: they lack trusted context/language/source.
      CREATE TABLE IF NOT EXISTS explanation_cache (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cache_key TEXT NOT NULL UNIQUE,
        video_path TEXT NOT NULL DEFAULT '',
        original_text TEXT NOT NULL,
        context_sentence TEXT NOT NULL DEFAULT '',
        context_before TEXT NOT NULL DEFAULT '',
        context_after TEXT NOT NULL DEFAULT '',
        language TEXT NOT NULL CHECK(language IN ('zh', 'en')),
        model TEXT NOT NULL,
        prompt_version TEXT NOT NULL,
        origin TEXT NOT NULL CHECK(origin IN ('ai', 'dictionary')),
        lookup_kind TEXT NOT NULL CHECK(lookup_kind IN ('word', 'sentence')),
        explanation TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sentence_audio (
        highlight_id TEXT PRIMARY KEY REFERENCES highlights(id) ON DELETE CASCADE,
        start_time REAL NOT NULL,
        end_time REAL NOT NULL,
        audio BLOB NOT NULL,
        saved_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS clips (
        id TEXT PRIMARY KEY,
        highlight_id TEXT NOT NULL REFERENCES highlights(id) ON DELETE CASCADE,
        start_time REAL NOT NULL,
        end_time REAL NOT NULL,
        audio BLOB NOT NULL,
        saved_at TEXT NOT NULL,
        status TEXT DEFAULT 'learning',
        ease REAL DEFAULT 2.5,
        interval INTEGER DEFAULT 0,
        repetitions INTEGER DEFAULT 0,
        next_review TEXT,
        last_review TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(highlight_id, start_time, end_time)
      );
      CREATE TABLE IF NOT EXISTS review_logs (
        id TEXT PRIMARY KEY,
        highlight_id TEXT REFERENCES highlights(id) ON DELETE SET NULL,
        clip_id TEXT REFERENCES clips(id) ON DELETE SET NULL,
        reviewed_at TEXT NOT NULL,
        quality INTEGER CHECK (quality BETWEEN 0 AND 3),
        before_srs TEXT,
        after_srs TEXT,
        source TEXT NOT NULL DEFAULT 'review'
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
      CREATE TABLE IF NOT EXISTS study_plan_checkins (
        plan_id INTEGER NOT NULL REFERENCES study_plans(id) ON DELETE CASCADE,
        checkin_date TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'checkin',
        created_at TEXT NOT NULL,
        PRIMARY KEY (plan_id, checkin_date)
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

    initializeDictationStore(db);

    if (!db.prepare('PRAGMA table_info(review_logs)').all().some(row => row.name === 'clip_id')) {
      db.exec('ALTER TABLE review_logs ADD COLUMN clip_id TEXT REFERENCES clips(id) ON DELETE SET NULL');
    }

    if (previousVersion < 6) {
      // 旧版只有日历百分比，无法还原漏打卡日期。按原进度等价的完成天数
      // 回填为 legacy_progress 兼容记录；新计划和新打卡绝不使用该推导。
      const legacyPlans = db.prepare('SELECT id, days, progress, created_at FROM study_plans WHERE progress > 0').all();
      const insertLegacyCheckin = db.prepare(`
        INSERT OR IGNORE INTO study_plan_checkins (plan_id, checkin_date, source, created_at)
        VALUES (?, ?, 'legacy_progress', ?)
      `);
      for (const plan of legacyPlans) {
        const days = Math.max(1, Math.floor(plan.days) || 7);
        const completedDays = Math.min(days, Math.max(0, Math.round(plan.progress * days / 100)));
        const start = plan.created_at ? formatLocalDate(new Date(plan.created_at)) : null;
        if (!start || parseLocalDate(start) === null) continue;
        for (let offset = 0; offset < completedDays; offset++) {
          const date = addLocalDays(start, offset);
          if (date) insertLegacyCheckin.run(plan.id, date, plan.created_at);
        }
      }
    }

    if (previousVersion < 4) {
      // Each previous audio record becomes an independent clip, with its old
      // ID and review schedule kept intact. Retain the old table for recovery.
      db.exec(`
        INSERT OR IGNORE INTO clips (
          id, highlight_id, start_time, end_time, audio, saved_at, status, ease,
          interval, repetitions, next_review, last_review, created_at, updated_at
        )
        SELECT h.id, h.id, a.start_time, a.end_time, a.audio, a.saved_at, h.status, h.ease,
          h.interval, h.repetitions, h.next_review, h.last_review, a.saved_at, a.saved_at
        FROM sentence_audio a JOIN highlights h ON h.id = a.highlight_id;
        UPDATE review_logs SET clip_id = highlight_id
        WHERE clip_id IS NULL AND highlight_id IN (SELECT id FROM clips WHERE id = highlight_id);
      `);
    }

    // A saved sentence is reviewed through its independent clips. Highlights
    // without a saved recording remain ordinary vocabulary/text review cards.
    db.exec(`
      CREATE VIEW IF NOT EXISTS review_items AS
        SELECT h.id, h.video_path, h.video_title, h.start_time, h.end_time, h.original_text,
          h.context_before, h.context_after, h.explanation, h.user_note, h.language,
          h.status, h.ease, h.interval, h.repetitions, h.next_review, h.last_review,
          h.query_count, h.last_queried_at, h.created_at, h.updated_at, 0 AS has_sentence_audio
        FROM highlights h
        WHERE NOT EXISTS (SELECT 1 FROM clips c WHERE c.highlight_id = h.id)
        UNION ALL
        SELECT c.id, h.video_path, h.video_title, c.start_time, c.end_time, h.original_text,
          h.context_before, h.context_after, h.explanation, h.user_note, h.language,
          c.status, c.ease, c.interval, c.repetitions, c.next_review, c.last_review,
          h.query_count, h.last_queried_at, c.created_at, c.updated_at, 1 AS has_sentence_audio
        FROM clips c JOIN highlights h ON h.id = c.highlight_id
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
      CREATE INDEX IF NOT EXISTS idx_review_logs_reviewed_at ON review_logs(reviewed_at);
      CREATE INDEX IF NOT EXISTS idx_review_logs_highlight ON review_logs(highlight_id);
      CREATE INDEX IF NOT EXISTS idx_review_logs_clip ON review_logs(clip_id);
      CREATE INDEX IF NOT EXISTS idx_learning_events_started_at ON learning_events(started_at);
      CREATE INDEX IF NOT EXISTS idx_video_progress_last_watched ON video_progress(last_watched DESC);
      CREATE INDEX IF NOT EXISTS idx_clips_status_review ON clips(status, next_review);
      CREATE INDEX IF NOT EXISTS idx_clips_created_at ON clips(created_at);
      CREATE INDEX IF NOT EXISTS idx_study_plans_status ON study_plans(status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_study_plans_status_created_id ON study_plans(status, created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_stories_created_at ON stories(created_at DESC);
    `);

    // The old schema only retains the most recent review of each highlight.
    // Import that known event once, without inventing earlier scores or dates.
    db.exec(`
      INSERT OR IGNORE INTO review_logs (id, highlight_id, clip_id, reviewed_at, source)
      SELECT 'legacy:' || h.id, h.id, c.id, strftime('%Y-%m-%dT%H:%M:%fZ', h.last_review), 'legacy'
      FROM highlights h LEFT JOIN clips c ON c.id = h.id AND c.highlight_id = h.id
      WHERE h.last_review IS NOT NULL AND julianday(h.last_review) IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM review_logs r WHERE r.highlight_id = h.id)
    `);

    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  });

  migrate();
  return { schemaVersion: SCHEMA_VERSION };
}

module.exports = { initializeDatabase, SCHEMA_VERSION };
