const fs = require('fs');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { randomUUID } = require('crypto');
const path = require('path');
const { ffmpegPath } = require('./media/ffmpegPath');
const { probeMedia } = require('./mediaProbe');

const runFFmpeg = promisify(execFile);
const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
const TAIL_SEARCH_SECONDS = 2;
const MIN_TAIL_SECONDS = 0.45;
const FALLBACK_TAIL_SECONDS = 1.1;
const SILENCE_PADDING_SECONDS = 0.15;

function validateRange({ videoPath, start, end }) {
  if (typeof videoPath !== 'string' || !videoPath.trim()) throw new Error('请选择视频');
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end - start > 60) {
    throw new Error('单句音频范围无效，请选择 60 秒以内的片段');
  }
}

// A subtitle timestamp often ends before the last spoken phoneme. Search a
// short region after it for a natural pause, with a minimum trailing margin.
function findCompleteSentenceEnd(stderr, windowStart, cueEnd, limit, nextCueStart) {
  const minimumEnd = Math.min(cueEnd + MIN_TAIL_SECONDS, limit);
  // 下一句边界只约束“有停顿证据”的搜索区间。边界太近或没有检测到
  // 停顿时仍用原有尾音余量，避免仅凭字幕时间无依据地截掉最后一个音。
  const hasSafeBoundary = Number.isFinite(nextCueStart) && nextCueStart >= cueEnd + MIN_TAIL_SECONDS;
  const searchLimit = hasSafeBoundary ? Math.min(limit, nextCueStart) : limit;
  let silenceStart = null;
  for (const match of stderr.matchAll(/silence_(start|end):\s*(-?\d+(?:\.\d+)?)/g)) {
    const time = windowStart + Number(match[2]);
    if (match[1] === 'start') {
      silenceStart = time;
    } else if (silenceStart !== null) {
      const candidate = Math.max(minimumEnd, silenceStart + SILENCE_PADDING_SECONDS);
      if (candidate <= time && silenceStart <= searchLimit) return Math.min(candidate, searchLimit);
      silenceStart = null;
    }
  }
  if (silenceStart !== null && silenceStart <= searchLimit) {
    return Math.min(searchLimit, Math.max(minimumEnd, silenceStart + SILENCE_PADDING_SECONDS));
  }
  return Math.min(limit, cueEnd + FALLBACK_TAIL_SECONDS);
}

async function completeSentenceEnd(videoPath, cueEnd, limit, nextCueStart) {
  if (limit <= cueEnd) return limit;
  const hasSafeBoundary = Number.isFinite(nextCueStart) && nextCueStart >= cueEnd + MIN_TAIL_SECONDS;
  const searchLimit = hasSafeBoundary ? Math.min(limit, nextCueStart) : limit;
  const windowStart = Math.max(0, cueEnd - 0.25);
  try {
    const { stderr } = await runFFmpeg(ffmpegPath, [
      '-nostdin', '-hide_banner', '-loglevel', 'info',
      '-ss', String(windowStart), '-i', videoPath, '-t', String(searchLimit - windowStart),
      '-map', '0:a:0', '-vn', '-af', 'silencedetect=noise=-38dB:d=0.18', '-f', 'null', '-'
    ], { encoding: 'utf8', maxBuffer: MAX_AUDIO_BYTES, timeout: 15000, windowsHide: true });
    return findCompleteSentenceEnd(stderr, windowStart, cueEnd, limit, nextCueStart);
  } catch (error) {
    console.warn('句尾停顿检测失败，使用预留尾音时间:', error.message);
    return Math.min(limit, cueEnd + FALLBACK_TAIL_SECONDS);
  }
}

async function extractSentenceAudio(range) {
  validateRange(range);
  const { videoPath } = range;
  const stat = await fs.promises.stat(videoPath).catch(() => null);
  if (!stat?.isFile()) throw new Error('找不到源视频文件');
  const media = await probeMedia(videoPath);
  if (!media.hasAudio) throw new Error('源视频没有音轨');
  const mediaEnd = media.duration > 0 ? media.duration : Infinity;
  const start = range.completeSentence ? Math.max(0, range.end - 60, range.start - 0.3) : range.start;
  const cueEnd = Math.min(range.end, mediaEnd);
  const end = range.completeSentence
    ? await completeSentenceEnd(videoPath, cueEnd, Math.min(mediaEnd, start + 60, cueEnd + TAIL_SEARCH_SECONDS), range.nextCueStart)
    : cueEnd;
  validateRange({ videoPath, start, end });
  const { stdout } = await runFFmpeg(ffmpegPath, [
    '-nostdin', '-hide_banner', '-loglevel', 'error',
    '-ss', String(start), '-i', videoPath, '-t', String(end - start),
    '-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-b:a', '96k', '-f', 'mp3', 'pipe:1'
  ], { encoding: 'buffer', maxBuffer: MAX_AUDIO_BYTES, timeout: 60000, windowsHide: true }).catch(error => {
    console.error('FFmpeg 单句提取失败:', error.stderr?.toString() || error.message);
    throw new Error('提取单句原声失败，请检查视频音轨和时间范围');
  });
  if (stdout.length < 256) throw new Error('未提取到音频，请检查视频音轨与字幕时间');
  return { audioBase64: stdout.toString('base64'), start, end };
}

// Keep the original clip timing with the audio. Later word/sentence queries can
// update a highlight's position without changing the saved recording.
const SAVED_SENTENCE_SELECT = `
  SELECT a.id, h.video_path AS videoPath, h.original_text AS text,
    a.start_time AS start, a.end_time AS end, a.saved_at AS savedAt
  FROM clips a JOIN highlights h ON h.id = a.highlight_id
`;

function saveSentence(db, payload) {
  validateRange(payload);
  const { videoPath, start, end, audioBase64 } = payload;
  const text = typeof payload.text === 'string' ? payload.text.trim() : '';
  if (!text) throw new Error('句子不能为空');
  if (typeof audioBase64 !== 'string' || !audioBase64 || audioBase64.length > Math.ceil(MAX_AUDIO_BYTES / 3) * 4) {
    throw new Error('单句音频无效');
  }
  const audio = Buffer.from(audioBase64, 'base64');
  if (audio.length < 256 || audio.length > MAX_AUDIO_BYTES) throw new Error('单句音频无效');

  return db.transaction(() => {
    const now = new Date().toISOString();
    if (payload.id) {
      const existing = db.prepare(`${SAVED_SENTENCE_SELECT} WHERE a.id = ?`).get(payload.id);
      if (!existing) throw new Error('收藏已不存在，请重新提取句子');
      if (existing.videoPath !== videoPath || existing.text !== text) throw new Error('更新收藏时句子和来源必须一致');
      const conflict = db.prepare(`
        SELECT 1 FROM clips a JOIN clips b ON a.highlight_id = b.highlight_id
        WHERE a.id = ? AND b.id != a.id AND b.start_time = ? AND b.end_time = ?
      `).get(payload.id, start, end);
      if (conflict) throw new Error('已有另一段相同时间范围的收藏');
      db.prepare('UPDATE clips SET start_time = ?, end_time = ?, audio = ?, saved_at = ?, updated_at = ? WHERE id = ?')
        .run(start, end, audio, now, now, payload.id);
      return db.prepare(`${SAVED_SENTENCE_SELECT} WHERE a.id = ?`).get(payload.id);
    }

    db.prepare(`
      INSERT INTO highlights (id, video_path, video_title, original_text, start_time, end_time, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'learning', ?, ?)
      ON CONFLICT(video_path, original_text) DO UPDATE SET
        video_title = COALESCE(highlights.video_title, excluded.video_title),
        start_time = COALESCE(highlights.start_time, excluded.start_time),
        end_time = COALESCE(highlights.end_time, excluded.end_time), updated_at = excluded.updated_at
    `).run(randomUUID(), videoPath, path.basename(videoPath), text, start, end, now, now);
    const highlight = db.prepare('SELECT * FROM highlights WHERE video_path = ? AND original_text = ?').get(videoPath, text);
    const existing = db.prepare('SELECT id FROM clips WHERE highlight_id = ? AND start_time = ? AND end_time = ?').get(highlight.id, start, end);
    if (existing) return db.prepare(`${SAVED_SENTENCE_SELECT} WHERE a.id = ?`).get(existing.id);
    const first = !db.prepare('SELECT 1 FROM clips WHERE highlight_id = ? LIMIT 1').get(highlight.id);
    const id = first ? highlight.id : randomUUID();
    const schedule = first ? highlight : { status: 'learning', ease: 2.5, interval: 0, repetitions: 0, next_review: null, last_review: null };
    db.prepare(`
      INSERT INTO clips (id, highlight_id, start_time, end_time, audio, saved_at,
        status, ease, interval, repetitions, next_review, last_review, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, highlight.id, start, end, audio, now, schedule.status, schedule.ease, schedule.interval, schedule.repetitions, schedule.next_review, schedule.last_review, now, now);
    if (first) db.prepare('UPDATE review_logs SET clip_id = ? WHERE highlight_id = ? AND clip_id IS NULL').run(id, highlight.id);
    return db.prepare(`${SAVED_SENTENCE_SELECT} WHERE a.id = ?`).get(id);
  })();
}

function getSavedSentences(db) {
  return db.prepare(`${SAVED_SENTENCE_SELECT} ORDER BY a.saved_at DESC, a.id`).all();
}

function readSentenceAudio(db, id) {
  const row = db.prepare('SELECT audio FROM clips WHERE id = ?').get(id);
  if (!row) throw new Error('未找到收藏的音频');
  return row.audio.toString('base64');
}

module.exports = { extractSentenceAudio, findCompleteSentenceEnd, saveSentence, getSavedSentences, readSentenceAudio };
