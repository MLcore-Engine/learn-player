const fs = require('fs');
const path = require('path');

function localDateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Split one active playback interval at local midnight (including DST). */
function splitPlaybackDays(startedAt, endedAt) {
  const result = [];
  let cursor = startedAt;
  while (cursor < endedAt) {
    const day = new Date(cursor);
    const midnight = new Date(day);
    midnight.setHours(24, 0, 0, 0);
    const until = Math.min(endedAt, midnight.getTime());
    result.push({ date: localDateKey(day), seconds: (until - cursor) / 1000 });
    cursor = until;
  }
  return result;
}

function getWatchTime(db, videoId, now = new Date()) {
  const gu = db.prepare('SELECT total_time FROM global_usage WHERE id = 1').get();
  const day = db.prepare('SELECT session_time FROM daily_usage WHERE date = ?').get(localDateKey(now));
  const video = videoId ? db.prepare('SELECT last_position FROM video_progress WHERE video_id = ?').get(videoId) : null;
  return { totalTime: gu?.total_time ?? 0, sessionTime: day?.session_time ?? 0, lastPosition: video?.last_position ?? 0 };
}

/** Idempotent writes allow the renderer to retry an interrupted IPC response. */
function recordPlayback(db, events) {
  return db.transaction(() => {
    for (const event of events) {
      const { id, mediaType, videoId, startedAt, endedAt, currentPosition } = event;
      if (typeof id !== 'string' || !id || !['video', 'sentence', 'review', 'story'].includes(mediaType)
        || !Number.isFinite(startedAt) || !Number.isFinite(endedAt) || startedAt < 0 || endedAt < startedAt) {
        throw new Error('无效的播放计时记录');
      }
      const startIso = new Date(startedAt).toISOString();
      const endIso = new Date(endedAt).toISOString();
      const seconds = (endedAt - startedAt) / 1000;
      if (seconds > 0) {
        const inserted = db.prepare(`
          INSERT OR IGNORE INTO learning_events(id, media_type, video_path, started_at, ended_at, duration_seconds)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(id, mediaType, videoId || null, startIso, endIso, seconds);
        if (inserted.changes) {
          db.prepare(`
            INSERT INTO global_usage(id, total_time, created_at, updated_at) VALUES(1, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET total_time = total_time + excluded.total_time, updated_at = excluded.updated_at
          `).run(seconds, endIso, endIso);
          const daily = db.prepare(`
            INSERT INTO daily_usage(date, session_time, created_at, updated_at) VALUES (?, ?, ?, ?)
            ON CONFLICT(date) DO UPDATE SET session_time = session_time + excluded.session_time, updated_at = excluded.updated_at
          `);
          for (const slice of splitPlaybackDays(startedAt, endedAt)) daily.run(slice.date, slice.seconds, endIso, endIso);
        }
      }
      // Audio clips count as study time but never replace the video's resume position.
      if (mediaType === 'video' && typeof videoId === 'string' && videoId && Number.isFinite(currentPosition) && currentPosition >= 0) {
        db.prepare(`
          INSERT INTO video_progress(video_id, last_position, last_watched, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(video_id) DO UPDATE SET last_position = excluded.last_position,
            last_watched = excluded.last_watched, updated_at = excluded.updated_at
          WHERE julianday(video_progress.updated_at) IS NULL OR julianday(video_progress.updated_at) <= julianday(excluded.updated_at)
        `).run(videoId, currentPosition, endIso, endIso, endIso);
      }
    }
    return getWatchTime(db);
  })();
}

function getRecentVideos(db, limit = 12) {
  return db.prepare(`
    SELECT video_id AS path, last_position AS lastPosition, last_watched AS lastWatched
    FROM video_progress WHERE video_id != '' ORDER BY julianday(last_watched) DESC LIMIT ?
  `).all(Math.floor(Math.max(0, Math.min(50, Number(limit) || 12))));
}

/** The user explicitly picks the relocated file; keep their old resume time. */
function relocateVideoProgress(db, oldPath, newPath) {
  if (!oldPath || !newPath || !fs.statSync(newPath).isFile()) throw new Error('请选择有效的视频文件');
  return db.transaction(() => {
    const previous = db.prepare('SELECT * FROM video_progress WHERE video_id = ?').get(oldPath);
    if (!previous) throw new Error('未找到旧视频的播放进度');
    if (oldPath === newPath) return previous.last_position ?? 0;
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO video_progress(video_id, last_position, last_watched, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(video_id) DO UPDATE SET
      last_position = excluded.last_position, last_watched = excluded.last_watched, updated_at = excluded.updated_at
    `).run(newPath, previous.last_position, now, previous.created_at || now, now);
    db.prepare('DELETE FROM video_progress WHERE video_id = ?').run(oldPath);
    db.prepare('UPDATE video_relocations SET current_path = ? WHERE current_path = ?').run(newPath, oldPath);
    db.prepare('DELETE FROM video_relocations WHERE original_path = ?').run(newPath);
    db.prepare(`INSERT INTO video_relocations(original_path, current_path) VALUES (?, ?)
      ON CONFLICT(original_path) DO UPDATE SET current_path = excluded.current_path`).run(oldPath, newPath);
    return previous.last_position ?? 0;
  })();
}

function resolveVideoSource(db, originalPath) {
  if (typeof originalPath !== 'string' || !originalPath || !db) return originalPath;
  const relocation = db.prepare('SELECT current_path FROM video_relocations WHERE original_path = ?').get(originalPath);
  return relocation?.current_path || originalPath;
}

async function findMatchingSubtitle(videoPath) {
  if (typeof videoPath !== 'string' || !videoPath) return null;
  const directory = path.dirname(videoPath);
  const base = path.basename(videoPath, path.extname(videoPath)).toLowerCase();
  const files = await fs.promises.readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const extension of ['.srt', '.vtt']) {
    const match = files.find(file => file.isFile() && path.extname(file.name).toLowerCase() === extension
      && path.basename(file.name, path.extname(file.name)).toLowerCase() === base);
    if (match) return path.join(directory, match.name);
  }
  return null;
}

module.exports = { localDateKey, splitPlaybackDays, getWatchTime, recordPlayback, getRecentVideos, relocateVideoProgress, resolveVideoSource, findMatchingSubtitle };
