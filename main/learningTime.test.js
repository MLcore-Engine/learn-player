/** @jest-environment node */
const { initializeDatabase } = require('./database');
const { recordPlayback, getWatchTime, splitPlaybackDays, localDateKey, getRecentVideos, relocateVideoProgress, resolveVideoSource, findMatchingSubtitle } = require('./learningTime');
const fs = require('fs');
const os = require('os');
const path = require('path');

let NativeDatabase;
try { NativeDatabase = require('better-sqlite3'); new NativeDatabase(':memory:').close(); }
catch (_) { NativeDatabase = null; }

describe('local playback days', () => {
  it('splits elapsed seconds across midnight in the local timezone', () => {
    const before = new Date(2026, 11, 18, 23, 59, 50).getTime();
    const after = before + 30_000;
    expect(splitPlaybackDays(before, after)).toEqual([{ date: '2026-12-18', seconds: 10 }, { date: '2026-12-19', seconds: 20 }]);
  });
});

(NativeDatabase ? describe : describe.skip)('learning time persistence', () => {
  let db;
  beforeEach(() => { db = new NativeDatabase(':memory:'); initializeDatabase(db); });
  afterEach(() => db.close());

  it('records all seconds, splits local days, and retries the same ID without double counting', () => {
    const start = new Date(2026, 11, 18, 23, 59, 50).getTime();
    const event = { id: 'one', mediaType: 'video', videoId: '/movie', startedAt: start, endedAt: start + 30_000, currentPosition: 754 };
    recordPlayback(db, [event]);
    recordPlayback(db, [event]);
    recordPlayback(db, [{ ...event, id: 'audio', mediaType: 'sentence', startedAt: start + 30_000, endedAt: start + 90_000, currentPosition: 2 }]);
    expect(getWatchTime(db, '/movie', new Date(2026, 11, 19, 8))).toEqual({ totalTime: 90, sessionTime: 80, lastPosition: 754 });
    expect(db.prepare('SELECT date, session_time FROM daily_usage ORDER BY date').all()).toEqual([
      { date: '2026-12-18', session_time: 10 }, { date: '2026-12-19', session_time: 80 }
    ]);
    expect(db.prepare('SELECT count(*) as count FROM learning_events').get().count).toBe(2);
  });

  it('does not let a delayed progress retry overwrite a newer position', () => {
    const now = Date.now();
    recordPlayback(db, [{ id: 'new', mediaType: 'video', videoId: '/movie', startedAt: now, endedAt: now, currentPosition: 754 }]);
    recordPlayback(db, [{ id: 'old', mediaType: 'video', videoId: '/movie', startedAt: now - 5000, endedAt: now - 5000, currentPosition: 2 }]);
    expect(getWatchTime(db, '/movie').lastPosition).toBe(754);
    expect(getRecentVideos(db)[0]).toMatchObject({ path: '/movie', lastPosition: 754 });
    expect(db.prepare('SELECT COUNT(*) as count FROM learning_events').get().count).toBe(0);
  });

  it('relocates a missing recent video and keeps the saved playback position', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lep-recent-'));
    try {
      const moved = path.join(dir, 'moved.mp4');
      const old = path.join(dir, 'old.mp4');
      fs.writeFileSync(moved, 'video');
      const now = Date.now();
      recordPlayback(db, [{ id: 'recent', mediaType: 'video', videoId: old, startedAt: now, endedAt: now, currentPosition: 754 }]);
      expect(relocateVideoProgress(db, old, moved)).toBe(754);
      expect(getWatchTime(db, moved).lastPosition).toBe(754);
      expect(getRecentVideos(db).map(video => video.path)).toEqual([moved]);
      fs.writeFileSync(old, 'different video');
      expect(resolveVideoSource(db, old)).toBe(moved);
      fs.writeFileSync(path.join(dir, 'MOVED.SRT'), 'subtitle');
      fs.writeFileSync(path.join(dir, 'moved.vtt'), 'subtitle');
      expect(await findMatchingSubtitle(moved)).toBe(path.join(dir, 'MOVED.SRT'));
      expect(localDateKey(new Date(2026, 11, 18, 1))).toBe('2026-12-18');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
