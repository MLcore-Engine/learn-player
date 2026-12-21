/**
 * Context-aware AI explanation cache.
 *
 * This table is deliberately separate from `highlights`: a learning card keeps
 * its existing identity/SRS/audio, while every (context, language, model,
 * prompt, origin) variant can retain its own explanation.
 */
const crypto = require('crypto');

const MAX_TEXT_LENGTH = 16000;
const MAX_EXPLANATION_LENGTH = 200000;
const LOOKUP_KINDS = new Set(['word', 'sentence']);
const ORIGINS = new Set(['ai', 'dictionary']);
const LANGUAGES = new Set(['zh', 'en']);

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function canonicalText(value, field, { required = false, maxLength = MAX_TEXT_LENGTH } = {}) {
  if (typeof value !== 'string') throw new Error(`${field} 必须是字符串`);
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (required && !normalized) throw new Error(`${field} 不能为空`);
  if (normalized.length > maxLength) throw new Error(`${field} 超出长度限制`);
  return normalized;
}

function normalizeContext(value) {
  if (!isRecord(value)) throw new Error('context 必须是对象');
  return {
    sentence: canonicalText(value.sentence ?? '', 'context.sentence'),
    before: canonicalText(value.before ?? '', 'context.before'),
    after: canonicalText(value.after ?? '', 'context.after')
  };
}

/** Validate the complete identity before either cache or learning writes occur. */
function normalizeCachePayload(payload, { requireExplanation = false } = {}) {
  if (!isRecord(payload)) throw new Error('讲解缓存参数必须是对象');
  const context = normalizeContext(payload.context);
  if (typeof payload.text !== 'string') throw new Error('text 必须是字符串');
  const originalText = payload.text.trim();
  if (!originalText) throw new Error('text 不能为空');
  if (originalText.length > MAX_TEXT_LENGTH) throw new Error('text 超出长度限制');
  const text = canonicalText(originalText, 'text', { required: true });
  const language = payload.language;
  const model = canonicalText(payload.model, 'model', { required: true, maxLength: 200 });
  const promptVersion = canonicalText(payload.promptVersion, 'promptVersion', { required: true, maxLength: 80 });
  const origin = payload.origin;
  const lookupKind = payload.lookupKind;

  if (!LANGUAGES.has(language)) throw new Error('language 必须是 zh 或 en');
  if (!ORIGINS.has(origin)) throw new Error('origin 必须是 ai 或 dictionary');
  if (!LOOKUP_KINDS.has(lookupKind)) throw new Error('lookupKind 必须是 word 或 sentence');

  if (payload.videoPath !== undefined && payload.videoPath !== null && typeof payload.videoPath !== 'string') {
    throw new Error('videoPath 必须是字符串');
  }
  const videoPath = payload.videoPath ?? '';
  if (videoPath.length > 4096) throw new Error('videoPath 超出长度限制');

  const normalized = {
    videoPath,
    text,
    originalText,
    context,
    language,
    model,
    promptVersion,
    origin,
    lookupKind
  };

  if (requireExplanation) {
    if (typeof payload.explanation !== 'string') throw new Error('explanation 必须是字符串');
    // Preserve Markdown/newlines in the answer; only identity fields are
    // whitespace-canonicalized above.
    normalized.explanation = payload.explanation.trim();
    if (!normalized.explanation) throw new Error('explanation 不能为空');
    if (normalized.explanation.length > MAX_EXPLANATION_LENGTH) throw new Error('explanation 超出长度限制');
    if (payload.recordLearning !== undefined && typeof payload.recordLearning !== 'boolean') throw new Error('recordLearning 无效');
    normalized.recordLearning = payload.recordLearning !== false;
  }
  if (payload.startTime !== undefined && payload.startTime !== null) {
    if (typeof payload.startTime !== 'number' || !Number.isFinite(payload.startTime) || payload.startTime < 0) {
      throw new Error('startTime 必须是非负有限数字');
    }
    normalized.startTime = payload.startTime;
  }
  if (payload.videoTitle !== undefined && payload.videoTitle !== null) {
    normalized.videoTitle = canonicalText(payload.videoTitle, 'videoTitle', { maxLength: 4096 });
  }
  return normalized;
}

/**
 * Canonical identity is case/punctuation preserving. Only whitespace is
 * canonicalized; no fuzzy matching or legacy (videoPath, text) fallback exists.
 */
function buildCacheKey(payload) {
  const identity = [
    payload.videoPath,
    payload.text,
    payload.context.sentence,
    payload.context.before,
    payload.context.after,
    payload.language,
    payload.model,
    payload.promptVersion,
    payload.origin,
    payload.lookupKind
  ];
  return crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

function getExplanationCache(db, payload) {
  if (!db) throw new Error('数据库未初始化');
  const normalized = normalizeCachePayload(payload);
  const cacheKey = buildCacheKey(normalized);
  const row = db.prepare(`
    SELECT cache_key AS cacheKey, explanation
    FROM explanation_cache
    WHERE cache_key = ? AND origin = ?
  `).get(cacheKey, normalized.origin);
  return row || null;
}

/**
 * Shared with createHighlight so the canonical learning identity and all SRS
 * fields keep their existing UPSERT semantics.
 */
function upsertHighlight(db, data, now) {
  const text = (data.original_text || '').trim();
  if (!text) throw new Error('original_text required');
  const videoPath = data.video_path || '';
  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO highlights (
      id, video_path, video_title, start_time, end_time, original_text,
      context_before, context_after, explanation, user_note, language,
      status, ease, interval, repetitions, next_review, last_review,
      query_count, last_queried_at, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    ON CONFLICT(video_path, original_text) DO UPDATE SET
      query_count = query_count + 1,
      last_queried_at = excluded.last_queried_at,
      explanation = COALESCE(excluded.explanation, explanation),
      language = COALESCE(excluded.language, language),
      context_before = COALESCE(excluded.context_before, context_before),
      context_after = COALESCE(excluded.context_after, context_after),
      start_time = COALESCE(excluded.start_time, start_time),
      end_time = COALESCE(excluded.end_time, end_time),
      updated_at = excluded.updated_at
  `).run(
    id, videoPath, data.video_title || null, data.start_time ?? null, data.end_time ?? null,
    text, data.context_before || null, data.context_after || null,
    data.explanation || null, data.user_note || null, data.language || null,
    data.status || 'learning', data.ease ?? 2.5, data.interval ?? 0, data.repetitions ?? 0,
    data.next_review || null, data.last_review || null, now, now, now
  );
  return db.prepare('SELECT * FROM highlights WHERE video_path = ? AND original_text = ?')
    .get(videoPath, text);
}

/** Cache write and the single learning query-count increment commit together. */
function saveExplanationCache(db, payload) {
  if (!db) throw new Error('数据库未初始化');
  const normalized = normalizeCachePayload(payload, { requireExplanation: true });
  const cacheKey = buildCacheKey(normalized);
  const now = new Date().toISOString();

  return db.transaction(() => {
    db.prepare(`
      INSERT INTO explanation_cache (
        cache_key, video_path, original_text, context_sentence, context_before,
        context_after, language, model, prompt_version, origin, lookup_kind,
        explanation, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET
        explanation = excluded.explanation,
        updated_at = excluded.updated_at
    `).run(
      cacheKey, normalized.videoPath, normalized.originalText, normalized.context.sentence,
      normalized.context.before, normalized.context.after, normalized.language,
      normalized.model, normalized.promptVersion, normalized.origin,
      normalized.lookupKind, normalized.explanation, now, now
    );

    // The sentence panel retains its explicit Save action. A lookup may
    // populate the cache without creating or incrementing a review card.
    if (!normalized.recordLearning) return { success: true, cacheKey };

    const highlight = upsertHighlight(db, {
      video_path: normalized.videoPath,
      video_title: normalized.videoTitle,
      start_time: normalized.startTime,
      original_text: normalized.originalText,
      context_before: normalized.context.before || null,
      context_after: normalized.context.after || null,
      explanation: normalized.explanation,
      language: normalized.language,
      status: 'learning'
    }, now);

    return { success: true, cacheKey, highlight };
  })();
}

module.exports = {
  getExplanationCache,
  saveExplanationCache,
  buildCacheKey,
  normalizeCachePayload,
  upsertHighlight
};
