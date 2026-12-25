/**
 * 主进程 IPC handler 集成测试（真实 SQLite，非 mock）
 *
 * 直接 require 生产代码 main/ipc/index.js，用注入的假 ipcMain 捕获 handler，
 * 再对真实 better-sqlite3 数据库调用它们。覆盖 legacy findHighlight、
 * context-aware explanation cache 以及 createHighlight 的 UPSERT 语义。
 *
 * 运行：CI=true npm test -- --testPathPattern=ipcIntegration
 *
 * 注意：better-sqlite3 是原生模块。项目的 postinstall 会按 Electron ABI 编译它，
 * 而 jest 跑在纯 Node 下，两者 ABI 不同，可能出现「Could not locate the bindings
 * file」。此时本文件整体跳过（不会让 npm test 失败）。如需启用：
 *
 *     npm rebuild better-sqlite3
 *
 * @jest-environment node
 */
import { findSubtitleAtTime } from '../utils/subtitleTiming';

jest.useFakeTimers();

// videoFrameExtractor 会 require('electron')，这里必须打桩
jest.mock('electron', () => ({
  app: {
    getPath: () => require('os').tmpdir(),
    getVersion: () => '1.1.0',
    on: () => {},
    whenReady: () => Promise.resolve()
  },
  ipcMain: { handle: () => {} },
  dialog: {},
  BrowserWindow: {}
}));

// axios v1 是纯 ESM，jest 默认不转译 node_modules，打桩掉。
// 本测试只碰 DB 相关 handler，不会真的发 HTTP。
jest.mock('axios', () => ({
  __esModule: true,
  default: { post: async () => ({ data: {} }) },
  post: async () => ({ data: {} })
}));

const fs = require('fs');
const os = require('os');
const path = require('path');

// eslint-disable-next-line @typescript-eslint/no-var-requires
const Database = require('better-sqlite3');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { registerIpcHandlers } = require('../../main/ipc/index.js');

const { initializeDatabase } = require('../../main/database');
const { authorizeMediaPath, registerGeneratedAudioFile, resetMediaAccess } = require('../../main/services/mediaAccess');

/** 在模块加载时就探测原生绑定，决定后续用例是跑还是跳过 */
function bootstrap(): {
  db: any;
  store: any;
  state: any;
  handlers: Map<string, (e: unknown, p?: unknown) => unknown>;
  listeners: Map<string, (e: unknown, p?: unknown) => void>;
  sender: any;
  userDataDir: string;
} | null {
  try {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lep-ipc-user-'));
    const dbPath = path.join(userDataDir, `lep-ipc-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
    const db = new Database(dbPath);
    initializeDatabase(db);

    const handlers = new Map<string, (e: unknown, p?: unknown) => unknown>();
    const listeners = new Map<string, (e: unknown, p?: unknown) => void>();
    const makeStore = (): any => {
      const data = new Map<string, unknown>();
      return {
        get: (k: string) => data.get(k),
        set: (k: string, v: unknown) => data.set(k, v),
        delete: (k: string) => data.delete(k),
        store: data
      };
    };
    const store = makeStore();
    const sender = { send: jest.fn(), once: jest.fn(), isDestroyed: () => false };
    const state: any = { db, mainWindow: { webContents: sender } };

    registerIpcHandlers({
      app: {
        getPath: () => userDataDir,
        getVersion: () => '1.1.0',
        on: () => {},
        whenReady: () => Promise.resolve()
      },
      ipcMain: {
        handle: (channel: string, fn: (e: unknown, p?: unknown) => unknown) => {
          handlers.set(channel, fn);
        },
        // registerIpcHandlers 里还用 ipcMain.on 注册了 loadSubtitle 等事件
        on: (channel: string, fn: (e: unknown, p?: unknown) => void) => {
          listeners.set(channel, fn);
        },
        removeListener: () => {},
        removeAllListeners: () => {}
      },
      dialog: { showOpenDialog: async () => ({ canceled: true }) },
      BrowserWindow: function BrowserWindowStub() {},
      store,
      state,
      autoUpdater: { on: () => {}, checkForUpdatesAndNotify: async () => {} }
    });

    return { db, store, state, handlers, listeners, sender, userDataDir };
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(
      '[ipcIntegration] better-sqlite3 原生绑定不可用，跳过集成测试。\n' +
        '如需启用：npm rebuild better-sqlite3\n' +
        `原因: ${(e as Error).message}`
    );
    return null;
  }
}

const ctx = bootstrap();
const d: typeof describe = ctx ? describe : describe.skip;

const invoke = (channel: string, payload?: unknown, event: unknown = { sender: ctx?.sender }): any => {
  if (!ctx) throw new Error('集成测试上下文未初始化');
  const h = ctx.handlers.get(channel);
  if (!h) throw new Error(`handler 未注册: ${channel}`);
  return h(event, payload);
};

/** 调用 ipcMain.on 注册的事件通道（如 loadSubtitle），返回 send 的调用记录 */
const emit = (channel: string, payload?: unknown): any[] => {
  if (!ctx) throw new Error('集成测试上下文未初始化');
  const fn = ctx.listeners.get(channel);
  if (!fn) throw new Error(`listener 未注册: ${channel}`);
  const sent: any[] = [];
  const previousWindow = ctx.state.mainWindow;
  ctx.state.mainWindow = {
    webContents: {
      send: (ch: string, data: unknown) => sent.push({ ch, data })
    }
  };
  try {
    fn({}, payload);
  } finally {
    ctx.state.mainWindow = previousWindow;
  }
  return sent;
};

d('主进程 IPC 集成测试', () => {
  beforeEach(() => {
    resetMediaAccess();
    ctx?.db.exec('DELETE FROM dictation_attempts; DELETE FROM explanation_cache; DELETE FROM review_logs; DELETE FROM highlights; DELETE FROM stories; DELETE FROM video_progress; DELETE FROM video_relocations; DELETE FROM learning_events; DELETE FROM global_usage; DELETE FROM daily_usage;');
  });

  afterAll(() => {
    try {
      ctx?.db.close();
    } catch {
      /* ignore */
    }
    if (ctx) fs.rmSync(ctx.userDataDir, { recursive: true, force: true });
  });

  it('reuses cached aggregate statements and avoids repeated review view scans', () => {
    const prepareSpy = jest.spyOn(ctx!.db, 'prepare');
    try {
      const first = invoke('getHighlightsStats');
      const firstQueryCount = prepareSpy.mock.calls.length;
      const second = invoke('getHighlightsStats');
      const secondQueryCount = prepareSpy.mock.calls.length - firstQueryCount;
      const sql = prepareSpy.mock.calls.map(([statement]) => String(statement)).join('\n');

      expect(second).toEqual(first);
      expect(firstQueryCount).toBeLessThanOrEqual(3);
      expect(secondQueryCount).toBe(0);
      expect(sql).toContain('WITH review_item_stats AS');
      expect(sql).not.toContain("date(created_at, 'localtime')");
    } finally {
      prepareSpy.mockRestore();
    }
  });

  describe('findHighlight（legacy 学习记录兼容读取）', () => {
    it('同视频同文本能命中', () => {
      ctx!.db
        .prepare(
          `INSERT INTO highlights (id, video_path, original_text, explanation)
           VALUES ('1', '/v/a.mp4', 'glimpse', '旧讲解')`
        )
        .run();

      const r = invoke('findHighlight', { videoPath: '/v/a.mp4', text: 'glimpse' });
      expect(r).not.toBeNull();
      expect(r.explanation).toBe('旧讲解');
    });

    it('文本不同 → 未命中', () => {
      ctx!.db
        .prepare(
          `INSERT INTO highlights (id, video_path, original_text, explanation)
           VALUES ('1', '/v/a.mp4', 'glimpse', '旧讲解')`
        )
        .run();

      expect(invoke('findHighlight', { videoPath: '/v/a.mp4', text: 'detailed' })).toBeNull();
    });

    it('视频不同 → 未命中（UNIQUE 键是 video_path + original_text 组合）', () => {
      ctx!.db
        .prepare(
          `INSERT INTO highlights (id, video_path, original_text, explanation)
           VALUES ('1', '/v/a.mp4', 'glimpse', '旧讲解')`
        )
        .run();

      expect(invoke('findHighlight', { videoPath: '/v/b.mp4', text: 'glimpse' })).toBeNull();
    });

    it('OCR 场景 video_path 为空串时也能命中', () => {
      ctx!.db
        .prepare(
          `INSERT INTO highlights (id, video_path, original_text, explanation)
           VALUES ('1', '', 'screen text', 'OCR 讲解')`
        )
        .run();

      const r = invoke('findHighlight', { videoPath: '', text: 'screen text' });
      expect(r && r.explanation).toBe('OCR 讲解');
    });

    it('videoPath 缺省时按空串查询，不报错', () => {
      expect(() => invoke('findHighlight', { text: 'x' })).not.toThrow();
    });

    it('库为空时返回 null 而不是报错', () => {
      expect(invoke('findHighlight', { videoPath: '/v/a.mp4', text: 'none' })).toBeNull();
    });
  });

  describe('context-aware explanation cache IPC', () => {
    const basePayload = () => ({
      videoPath: '/v/a.mp4',
      text: 'bank',
      context: { sentence: 'The bank was closed.', before: 'We walked downtown.', after: 'So we went home.' },
      language: 'zh',
      model: 'step-5',
      promptVersion: 'context-v1',
      origin: 'ai',
      lookupKind: 'word',
      startTime: 10
    });

    it('keeps Chinese and English variants separate while preserving one learning identity', () => {
      const base = basePayload();
      expect(invoke('getExplanationCache', base)).toBeNull();

      const zh = invoke('saveExplanationCache', { ...base, explanation: '中文：银行' });
      expect(zh.success).toBe(true);
      expect(invoke('getExplanationCache', base).explanation).toBe('中文：银行');
      expect(invoke('getExplanationCache', { ...base, language: 'en' })).toBeNull();

      const en = invoke('saveExplanationCache', { ...base, language: 'en', explanation: 'English: financial institution.' });
      expect(en.highlight.id).toBe(zh.highlight.id);
      expect(en.highlight.language).toBe('en');
      expect(en.highlight.query_count).toBe(2);
      expect(invoke('getExplanationCache', base).explanation).toBe('中文：银行');
      expect(invoke('getExplanationCache', { ...base, language: 'en' }).explanation).toBe('English: financial institution.');
      expect(ctx!.db.prepare('SELECT COUNT(*) AS count FROM explanation_cache').get().count).toBe(2);
    });

    it('does not increment query_count on reads and records one increment per completed lookup', () => {
      const base = basePayload();
      invoke('saveExplanationCache', { ...base, explanation: '银行' });
      invoke('getExplanationCache', base);
      invoke('getExplanationCache', base);
      expect(ctx!.db.prepare('SELECT query_count FROM highlights').get().query_count).toBe(1);

      invoke('saveExplanationCache', { ...base, explanation: '银行' });
      expect(ctx!.db.prepare('SELECT query_count FROM highlights').get().query_count).toBe(2);
    });

    it('allows cache-only lookups without creating a learning card', () => {
      const base = basePayload();
      const cached = invoke('saveExplanationCache', { ...base, explanation: '银行', recordLearning: false });
      expect(cached.success).toBe(true);
      expect(invoke('getExplanationCache', base).explanation).toBe('银行');
      expect(invoke('findHighlight', { videoPath: base.videoPath, text: base.text })).toBeNull();
      const saved = invoke('saveExplanationCache', { ...base, explanation: '银行' });
      expect(saved.highlight.query_count).toBe(1);
    });

    it('isolates multiple senses by exact current/neighboring context, model and origin', () => {
      const base = basePayload();
      invoke('saveExplanationCache', { ...base, explanation: '金融机构' });
      expect(invoke('getExplanationCache', {
        ...base, context: { sentence: 'The river bank was muddy.', before: 'It rained.', after: 'We stayed dry.' }
      })).toBeNull();
      expect(invoke('getExplanationCache', { ...base, model: 'step-4' })).toBeNull();
      expect(invoke('getExplanationCache', { ...base, origin: 'dictionary' })).toBeNull();

      invoke('saveExplanationCache', { ...base, origin: 'dictionary', explanation: '词典：银行' });
      expect(invoke('getExplanationCache', base).explanation).toBe('金融机构');
      expect(invoke('getExplanationCache', { ...base, origin: 'dictionary' }).explanation).toBe('词典：银行');
    });

    it('leaves legacy highlights readable but never treats them as safe cache entries', () => {
      ctx!.db.prepare("INSERT INTO highlights(id, video_path, original_text, explanation, language) VALUES('legacy', '/v/a.mp4', 'bank', '旧中文讲解', 'zh')").run();
      expect(invoke('findHighlight', { videoPath: '/v/a.mp4', text: 'bank' }).explanation).toBe('旧中文讲解');
      expect(invoke('getExplanationCache', basePayload())).toBeNull();
    });

    it('rolls back cache and learning writes together through the IPC handler', () => {
      ctx!.db.exec("CREATE TRIGGER fail_highlight BEFORE INSERT ON highlights BEGIN SELECT RAISE(ABORT, 'highlight failure'); END");
      try {
        expect(invoke('saveExplanationCache', { ...basePayload(), explanation: '银行' })).toEqual({ error: 'highlight failure' });
        expect(ctx!.db.prepare('SELECT COUNT(*) AS count FROM explanation_cache').get().count).toBe(0);
        expect(ctx!.db.prepare('SELECT COUNT(*) AS count FROM highlights').get().count).toBe(0);
      } finally {
        ctx!.db.exec('DROP TRIGGER fail_highlight');
      }
    });

    it('validates explicit cache identity fields', () => {
      expect(invoke('getExplanationCache', { videoPath: '/v/a.mp4', text: 'bank' })).toHaveProperty('error');
      expect(invoke('saveExplanationCache', { ...basePayload(), language: 'fr', explanation: 'banque' })).toHaveProperty('error');
      expect(invoke('getExplanationCache', basePayload(), { sender: {} })).toEqual({ error: '不受信任的 IPC 来源' });
    });
  });

  it('saves graded dictation attempts through trusted IPC without duplicate history', () => {
    const attempt = {
      practiceId: 'practice', attemptNumber: 1, attemptKind: 'first', videoPath: '/v/a.mp4', start: 1, end: 3,
      referenceText: 'I can hear it.', answerText: 'I hear it.', correctCount: 3, referenceCount: 4,
      accuracy: 75, replayCount: 1, elapsedMs: 2000
    };
    expect(invoke('saveDictationAttempt', attempt, { sender: {} }).success).toBe(false);
    expect(invoke('saveDictationAttempt', attempt)).toEqual({ success: true });
    expect(invoke('saveDictationAttempt', attempt)).toEqual({ success: true });
    expect(ctx!.db.prepare('SELECT * FROM dictation_attempts').all()).toEqual([
      expect.objectContaining({ answer_text: attempt.answerText, accuracy: 75, attempt_kind: 'first', replay_count: 1 })
    ]);
  });

  describe('createHighlight 的 UPSERT 语义', () => {
    it('首次插入生成新行，query_count = 1', () => {
      invoke('createHighlight', {
        video_path: '/v/a.mp4',
        original_text: 'glimpse',
        explanation: '讲解 A',
        status: 'learning'
      });

      const row = ctx!.db.prepare('SELECT * FROM highlights').get() as any;
      expect(row.query_count).toBe(1);
      expect(row.explanation).toBe('讲解 A');
      expect(row.status).toBe('learning');
    });

    it('同键重复插入只更新不新增，且 query_count 自增', () => {
      invoke('createHighlight', { video_path: '/v/a.mp4', original_text: 'glimpse', explanation: '讲解 A' });
      invoke('createHighlight', { video_path: '/v/a.mp4', original_text: 'glimpse', explanation: '讲解 B' });

      const rows = ctx!.db.prepare('SELECT * FROM highlights').all() as any[];
      expect(rows).toHaveLength(1);
      expect(rows[0].query_count).toBe(2);
      expect(rows[0].explanation).toBe('讲解 B');
    });

    it('不同视频同文本是两行', () => {
      invoke('createHighlight', { video_path: '/v/a.mp4', original_text: 'glimpse', explanation: 'A' });
      invoke('createHighlight', { video_path: '/v/b.mp4', original_text: 'glimpse', explanation: 'B' });

      expect((ctx!.db.prepare('SELECT * FROM highlights').all() as any[]).length).toBe(2);
    });
  });

  describe('legacy 学习记录 IPC 兼容', () => {
    it('旧客户端仍可写入、读取并重复 UPSERT 同一学习对象', () => {
      invoke('createHighlight', {
        video_path: '/v/movie.mp4',
        original_text: 'serendipity',
        explanation: '**serendipity** /ˌsɛrənˈdɪpəti/ n. 意外发现',
        status: 'learning'
      });

      const cached = invoke('findHighlight', { videoPath: '/v/movie.mp4', text: 'serendipity' });
      expect(cached).not.toBeNull();
      expect(cached.explanation).toContain('serendipity');

      invoke('createHighlight', {
        video_path: '/v/movie.mp4',
        original_text: 'serendipity',
        explanation: cached.explanation,
        status: 'learning'
      });

      const row = ctx!.db.prepare('SELECT * FROM highlights').get() as any;
      expect(row.query_count).toBe(2);
    });

    it('旧学习记录读取不应受 status 影响（archived 的词仍可访问）', () => {
      invoke('createHighlight', {
        video_path: '/v/a.mp4',
        original_text: 'word',
        explanation: '讲解',
        status: 'archived'
      });

      const r = invoke('findHighlight', { videoPath: '/v/a.mp4', text: 'word' });
      expect(r && r.explanation).toBe('讲解');
    });
  });

  describe('submitReview 的 status 状态流转', () => {
    const seed = (over: Record<string, unknown> = {}): void => {
      ctx!.db
        .prepare(
          `INSERT INTO highlights (id, video_path, original_text, explanation, status, ease, interval, repetitions)
           VALUES (?, ?, ?, 'x', ?, 2.5, 0, 0)`
        )
        .run(over.id ?? '1', '/v/a.mp4', over.text ?? 'w', over.status ?? 'learning');
    };

    const statusOf = (id: string): string =>
      (ctx!.db.prepare('SELECT status FROM highlights WHERE id = ?').get(id) as any).status;

    it('首次「良好」→ learning 推进为 reviewed', () => {
      seed();
      const r = invoke('submitReview', { id: '1', quality: 2 });
      expect(r.success).toBe(true);
      expect(r.status).toBe('reviewed');
      expect(statusOf('1')).toBe('reviewed');
    });

    it('连续成功且间隔达标 → mastered', () => {
      // 直接构造一个已接近达标的行，避免在测试里连点十几次
      seed({ status: 'reviewed' });
      ctx!.db
        .prepare('UPDATE highlights SET repetitions = 3, interval = 20, ease = 2.5 WHERE id = ?')
        .run('1');

      const r = invoke('submitReview', { id: '1', quality: 3 });
      expect(r.status).toBe('mastered');
      expect(statusOf('1')).toBe('mastered');
    });

    it('「重来」把 mastered 打回 learning', () => {
      seed({ status: 'mastered' });
      const r = invoke('submitReview', { id: '1', quality: 0 });
      expect(r.status).toBe('learning');
      expect(statusOf('1')).toBe('learning');
      expect(r.srs_data.repetitions).toBe(0);
      expect(r.srs_data.interval).toBe(1);
    });

    it('archived 的词被复习后仍保持 archived', () => {
      seed({ status: 'archived' });
      const r = invoke('submitReview', { id: '1', quality: 3 });
      expect(r.status).toBe('archived');
      expect(statusOf('1')).toBe('archived');
    });

    it('返回体带上 status，前端可据此即时刷新 UI', () => {
      seed();
      const r = invoke('submitReview', { id: '1', quality: 2 });
      expect(Object.keys(r)).toContain('status');
      expect(Object.keys(r)).toContain('srs_data');
    });

    it('status 推进后 getHighlightsStats 立刻能统计到', () => {
      seed({ id: '1', text: 'w1' });
      seed({ id: '2', text: 'w2', status: 'archived' });
      invoke('submitReview', { id: '1', quality: 2 });

      const stats = invoke('getHighlightsStats');
      expect(stats.reviewedHighlights).toBe(1);
      expect(stats.archivedHighlights).toBe(1);
      expect(stats.masteredHighlights).toBe(0);
    });
  });

  describe('getDueHighlights 的 excludeStatus', () => {
    const seed = (id: string, status: string, nextReview: string | null): void => {
      ctx!.db
        .prepare(
          `INSERT INTO highlights (id, video_path, original_text, status, next_review)
           VALUES (?, '/v/a.mp4', ?, ?, ?)`
        )
        .run(id, `w-${id}`, status, nextReview);
    };

    it('excludeStatus=archived 会排除归档词，其余到期词都返回', () => {
      seed('1', 'learning', null);
      seed('2', 'reviewed', null);
      seed('3', 'mastered', null);
      seed('4', 'archived', null);

      const r = invoke('getDueHighlights', { limit: 20, excludeStatus: 'archived' }) as any[];
      expect(r.map((x) => x.id).sort()).toEqual(['1', '2', '3']);
    });

    it('回归：reviewed/mastered 但已到期的词不能被漏掉', () => {
      // 这正是原先 status=learning 过滤会踩的坑
      seed('1', 'reviewed', '2020-01-01T00:00:00.000Z');
      seed('2', 'mastered', '2020-01-01T00:00:00.000Z');

      const r = invoke('getDueHighlights', { limit: 20, excludeStatus: 'archived' }) as any[];
      expect(r).toHaveLength(2);
    });

    it('未到期的词不进入队列', () => {
      seed('1', 'learning', '2099-01-01T00:00:00.000Z');
      const r = invoke('getDueHighlights', { limit: 20, excludeStatus: 'archived' }) as any[];
      expect(r).toHaveLength(0);
    });

    it('不带 excludeStatus 时同样排除归档词', () => {
      seed('1', 'learning', null);
      seed('2', 'archived', null);
      const r = invoke('getDueHighlights', { limit: 20 }) as any[];
      expect(r.map(x => x.id)).toEqual(['1']);
    });
  });

  describe('loadSubtitle', () => {
    // 注意：随机后缀必须加在扩展名之后，否则 path.extname() 取不到 .srt/.ass
    const write = (ext: string, content: string): string => {
      const p2 = path.join(
        os.tmpdir(),
        `lep-sub-${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`
      );
      fs.writeFileSync(p2, content);
      return p2;
    };

    it('.srt 用真实 parseSync 输出归一化为扁平秒结构并按 start 排序', () => {
      // 故意乱序，且时间带毫秒：parseSync 返回 {type:'cue', data:{start:ms,end:ms,text}}
      const f = write(
        '.srt',
        '1\n00:00:02,000 --> 00:00:03,500\nSecond\n\n' +
          '2\n00:00:01,500 --> 00:00:02,500\nFirst\n\n' +
          '3\n00:00:00,250 --> 00:00:01,000\nZero\n'
      );
      const sent = emit('loadSubtitle', { subtitlePath: f });
      expect(sent[0].data.success).toBe(true);
      expect(sent[0].data.subtitles).toEqual([
        { start: 0.25, end: 1, text: 'Zero' },
        { start: 1.5, end: 2.5, text: 'First' },
        { start: 2, end: 3.5, text: 'Second' }
      ]);
      // 断言不再是原始嵌套结构
      expect(sent[0].data.subtitles[0]).not.toHaveProperty('data');
      expect(sent[0].data.subtitles[0]).not.toHaveProperty('type');
      fs.unlinkSync(f);
    });

    it('.vtt 过滤 header/NOTE 并归一化 cue 为秒', () => {
      const f = write(
        '.vtt',
        'WEBVTT\n\nNOTE comment\n\n00:00:01.500 --> 00:00:03.250\nHello vtt\n'
      );
      const sent = emit('loadSubtitle', { subtitlePath: f });
      expect(sent[0].data.success).toBe(true);
      expect(sent[0].data.subtitles).toEqual([{ start: 1.5, end: 3.25, text: 'Hello vtt' }]);
      fs.unlinkSync(f);
    });

    it('过滤非法 cue（end<=start、零时长、空文本）', () => {
      const f = write(
        '.srt',
        '1\n00:00:05,000 --> 00:00:03,000\nReversed\n\n' +
          '2\n00:00:00,000 --> 00:00:00,000\nZeroLength\n\n' +
          '3\n00:00:01,000 --> 00:00:02,000\n\n' +
          '4\n00:00:03,000 --> 00:00:04,000\nValid\n'
      );
      const sent = emit('loadSubtitle', { subtitlePath: f });
      expect(sent[0].data.success).toBe(true);
      expect(sent[0].data.subtitles).toEqual([{ start: 3, end: 4, text: 'Valid' }]);
      fs.unlinkSync(f);
    });

    it('归一化后的字幕可直接驱动字幕浮层的二分匹配', () => {
      const f = write(
        '.srt',
        '1\n00:00:01,500 --> 00:00:02,500\nFirst line\n\n' +
          '2\n00:00:02,500 --> 00:00:03,500\nSecond line\n'
      );
      const sent = emit('loadSubtitle', { subtitlePath: f });
      const subtitles = sent[0].data.subtitles as Array<{ start: number; end: number; text: string }>;
      expect(findSubtitleAtTime(subtitles, 1.2)).toBeNull();
      expect(findSubtitleAtTime(subtitles, 1.5)?.text).toBe('First line');
      expect(findSubtitleAtTime(subtitles, 2.49)?.text).toBe('First line');
      // end 为开区间：共享边界命中后一条
      expect(findSubtitleAtTime(subtitles, 2.5)?.text).toBe('Second line');
      expect(findSubtitleAtTime(subtitles, 3.5)).toBeNull();
      fs.unlinkSync(f);
    });

    it('cleans ASS override blocks in SRT, preserves bilingual lines and top positioning, and deduplicates identical cues', () => {
      const f = write('.srt',
        '1\n00:00:27,000 --> 00:00:29,000\n{\\fs16\\an2\\b0}中文\nLook ahead.\n\n' +
        '2\n00:00:27,000 --> 00:00:29,000\n中文\nLook ahead.\n\n' +
        '3\n00:03:56,680 --> 00:04:00,910\n{\\an8\\}餐厅\n\n' +
        '4\n00:04:01,000 --> 00:04:02,000\n{laughs} {\\i1}Hello\\Nworld{\\i0}\n'
      );
      const sent = emit('loadSubtitle', { subtitlePath: f });
      expect(sent[0].data.subtitles).toEqual([
        { start: 27, end: 29, text: '中文\nLook ahead.' },
        { start: 236.68, end: 240.91, text: '餐厅', position: 'top' },
        { start: 241, end: 242, text: '{laughs} Hello\nworld' }
      ]);
      fs.unlinkSync(f);
    });

    it('.ass 给出可操作的错误提示，而不是解析器的怪话', () => {
      // 回归：此前 ass/ssa 会走 parseSync，抛
      // "expected timestamp at row 1, but received: [Script Info]"
      const f = write('.ass', '[Script Info]\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Hi\n');
      const sent = emit('loadSubtitle', { subtitlePath: f });
      expect(sent[0].data.success).toBe(false);
      expect(sent[0].data.error).toBe('暂不支持 ASS/SSA 字幕，请先转换为 SRT 或 VTT 格式');
      fs.unlinkSync(f);
    });

    it('.ssa 同样被拦截', () => {
      const f = write('.ssa', '[Script Info]\n');
      const sent = emit('loadSubtitle', { subtitlePath: f });
      expect(sent[0].data.success).toBe(false);
      expect(sent[0].data.error).toContain('ASS/SSA');
      fs.unlinkSync(f);
    });

    it('路径为空时返回引导性错误', () => {
      const sent = emit('loadSubtitle', { subtitlePath: '' });
      expect(sent[0].data.success).toBe(false);
      expect(sent[0].data.error).toBe('请手动选择有效的字幕文件');
    });

    it('文件不存在时返回引导性错误', () => {
      const sent = emit('loadSubtitle', { subtitlePath: '/no/such/file.srt' });
      expect(sent[0].data.success).toBe(false);
    });
  });

  describe('按日期查询学习记录', () => {
    it('只返回所选本地日期的记录，并拒绝非法日期', () => {
      invoke('createHighlight', { video_path: '/v.mp4', original_text: 'today word' });
      invoke('createHighlight', { video_path: '/v.mp4', original_text: 'yesterday word' });
      const previousDay = new Date();
      previousDay.setDate(previousDay.getDate() - 1);
      ctx!.db.prepare("UPDATE highlights SET created_at = ? WHERE original_text = 'yesterday word'").run(previousDay.toISOString());
      const localKey = (offset = 0) => {
        const d = new Date();
        d.setDate(d.getDate() + offset);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      };
      const today = invoke('getHighlightsByDate', { date: localKey() });
      expect(today.map((row: { original_text: string }) => row.original_text)).toEqual(['today word']);
      const yesterday = invoke('getHighlightsByDate', { date: localKey(-1) });
      expect(yesterday.map((row: { original_text: string }) => row.original_text)).toEqual(['yesterday word']);
      expect(invoke('getHighlightsByDate', { date: '2026-02-30' })).toEqual({ error: '日期无效' });
      expect(invoke('getHighlightsByDate', { date: 'bad' })).toEqual({ error: '日期格式无效，应为 YYYY-MM-DD' });
    });
  });

  describe('视频路径授权不能被播放记录写入绕过', () => {
    it('rejects arbitrary paths in playback, relocation, URL and sentence-audio IPC', async () => {
      const arbitrary = path.join(ctx!.userDataDir, 'private.mp4');
      fs.writeFileSync(arbitrary, 'private');
      const now = Date.now();

      ctx!.listeners.get('updateWatchTime')!({ sender: ctx!.sender }, {
        videoId: arbitrary,
        deltaSeconds: 1,
        currentPosition: 1
      });
      expect(ctx!.db.prepare('SELECT COUNT(*) AS count FROM video_progress').get().count).toBe(0);

      expect(invoke('recordPlayback', [{
        id: 'arbitrary-playback',
        mediaType: 'video',
        videoId: arbitrary,
        startedAt: now,
        endedAt: now + 1000,
        currentPosition: 1
      }])).toMatchObject({ success: false, error: '视频未授权' });
      expect(ctx!.db.prepare('SELECT COUNT(*) AS count FROM video_progress').get().count).toBe(0);

      await expect(invoke('getVideoHttpUrl', arbitrary)).rejects.toThrow('未授权');
      expect(await invoke('extractSentenceAudio', { videoPath: arbitrary, start: 0, end: 1 }))
        .toMatchObject({ success: false, error: '视频未授权，请重新选择' });
    });

    it('still records and relocates a user-selected video', async () => {
      const selected = path.join(ctx!.userDataDir, 'selected.mp4');
      const moved = path.join(ctx!.userDataDir, 'moved.mp4');
      fs.writeFileSync(selected, 'selected');
      fs.writeFileSync(moved, 'moved');
      await authorizeMediaPath(selected, ctx!.sender);
      const now = Date.now();
      expect(invoke('recordPlayback', [{
        id: 'selected-playback',
        mediaType: 'video',
        videoId: selected,
        startedAt: now,
        endedAt: now + 1000,
        currentPosition: 12
      }]).success).toBe(true);
      expect(ctx!.db.prepare('SELECT last_position FROM video_progress WHERE video_id = ?').get(selected).last_position).toBe(12);

      expect(invoke('relocateVideoProgress', { oldPath: selected, newPath: moved }))
        .toMatchObject({ success: false, error: '新视频必须由用户重新选择' });
      await authorizeMediaPath(moved, ctx!.sender);
      expect(invoke('relocateVideoProgress', { oldPath: selected, newPath: moved }))
        .toMatchObject({ success: true, lastPosition: 12 });
    });
  });

  describe('故事音频登记与删除边界', () => {
    const storiesDir = () => path.join(ctx!.userDataDir, 'stories');
    const generatedAudio = (name: string, content = 'audio') => {
      fs.mkdirSync(storiesDir(), { recursive: true });
      const filePath = path.join(storiesDir(), name);
      fs.writeFileSync(filePath, content);
      return filePath;
    };

    it('registers only recorded TTS output and rejects arbitrary replacement paths', async () => {
      const generated = generatedAudio('tts_123_recorded.mp3');
      registerGeneratedAudioFile(generated, { storiesDir: storiesDir() });
      const saved = invoke('saveStory', { bodyEn: 'story', audioPath: generated, audioSize: 5 });
      expect(saved.success).toBe(true);
      expect(invoke('getStory', { id: saved.id }).audio_path).toBe(fs.realpathSync(generated));

      const arbitrary = path.join(ctx!.userDataDir, 'private.mp3');
      fs.writeFileSync(arbitrary, 'private');
      expect(invoke('updateStoryAudio', { id: saved.id, audioPath: arbitrary, audioSize: 7 }))
        .toMatchObject({ error: expect.stringContaining('只能使用应用生成目录') });
      expect(invoke('getStory', { id: saved.id }).audio_path).toBe(fs.realpathSync(generated));

      const unrecorded = generatedAudio('tts_123_unrecorded.mp3');
      expect(invoke('saveStory', { bodyEn: 'story', audioPath: unrecorded }))
        .toMatchObject({ error: expect.stringContaining('不是本次应用生成') });
    });

    it('keeps historical audio readable but never deletes paths outside app control', async () => {
      const historical = path.join(ctx!.userDataDir, 'historical.mp3');
      fs.writeFileSync(historical, 'historical');
      const inserted = ctx!.db.prepare('INSERT INTO stories(body_en, audio_path) VALUES (?, ?)').run('legacy', historical);
      expect(await invoke('readAudioFile', historical)).toMatchObject({ success: true, size: 10 });
      expect(invoke('deleteStory', { id: inserted.lastInsertRowid }).success).toBe(true);
      expect(fs.existsSync(historical)).toBe(true);
    });

    it('does not unlink controlled audio while another story still references it', async () => {
      const generated = generatedAudio('tts_123_shared.mp3');
      registerGeneratedAudioFile(generated, { storiesDir: storiesDir() });
      const first = invoke('saveStory', { bodyEn: 'first', audioPath: generated });
      const second = invoke('saveStory', { bodyEn: 'second', audioPath: generated });
      expect(invoke('deleteStory', { id: first.id }).success).toBe(true);
      expect(fs.existsSync(generated)).toBe(true);
      expect(invoke('deleteStory', { id: second.id }).success).toBe(true);
      expect(fs.existsSync(generated)).toBe(false);
    });
  });

  describe('故事时间戳', () => {
    it('saveStory 显式写入 UTC 时间，旧 NULL 日期仍可安全读取', () => {
      const before = Date.now();
      const saved = invoke('saveStory', {
        title: 'A story',
        bodyEn: 'A saved story.',
        vocabWords: ['save']
      });
      const after = Date.now();
      expect(saved.success).toBe(true);
      const row = invoke('getStory', { id: saved.id });
      expect(row.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(Date.parse(row.created_at)).toBeGreaterThanOrEqual(before);
      expect(Date.parse(row.created_at)).toBeLessThanOrEqual(after);

      ctx!.db.prepare('UPDATE stories SET created_at = NULL WHERE id = ?').run(saved.id);
      expect(invoke('getStories')).toEqual([expect.objectContaining({ id: saved.id, created_at: null })]);
    });

    it('按真实时间排序新 ISO 时间、旧 SQLite UTC 时间和未知日期', () => {
      const insert = ctx!.db.prepare('INSERT INTO stories(title, body_en, created_at) VALUES(?, ?, ?)');
      insert.run('legacy', 'old', '2026-12-19 15:30:00');
      insert.run('newer', 'new', '2026-12-19T16:30:00.000Z');
      insert.run('unknown', 'unknown', null);
      expect(invoke('getStories').map((row: { title: string }) => row.title))
        .toEqual(['newer', 'legacy', 'unknown']);
    });
  });

  describe('字典状态与自选文件', () => {
    it('默认（未配置）时 isCustom=false 且指向默认路径', () => {
      const r = invoke('getDictionaryStatus');
      expect(r.isCustom).toBe(false);
      expect(r.exists).toBe(false); // 仓库里没有随附 .mdx
      expect(r.defaultPath).toContain('resources');
      expect(r.path).toBe(r.defaultPath);
    });

    it('用户取消选择时返回 canceled，不修改配置', async () => {
      const r = await invoke('selectDictionaryFile');
      expect(r.canceled).toBe(true);
      expect(ctx!.store.get('dictionaryPath')).toBeUndefined();
    });

    it('自定义路径指向不存在的文件时，回退到默认路径', () => {
      ctx!.store.set('dictionaryPath', '/definitely/not/here.mdx');
      const r = invoke('getDictionaryStatus');
      expect(r.isCustom).toBe(false);
      expect(r.path).toBe(r.defaultPath);
      ctx!.store.delete('dictionaryPath');
    });

    it('自定义路径存在时 isCustom=true', () => {
      const fake = path.join(os.tmpdir(), `fake-dict-${Date.now()}.mdx`);
      fs.writeFileSync(fake, 'x');
      ctx!.store.set('dictionaryPath', fake);

      const r = invoke('getDictionaryStatus');
      expect(r.isCustom).toBe(true);
      expect(r.path).toBe(fake);
      expect(r.exists).toBe(true);

      ctx!.store.delete('dictionaryPath');
      fs.unlinkSync(fake);
    });

    it('字典缺失时 lookupWord 返回明确错误而不是抛异常', async () => {
      ctx!.store.delete('dictionaryPath');
      const r = await invoke('lookupWord', 'glimpse');
      expect(r.success).toBe(false);
      expect(r.error).toBe('字典文件不存在');
      expect(r.code).toBe('DICTIONARY_MISSING');
    });
  });

  describe('getHighlightsStats', () => {
    it('按 status 统计各状态数量', () => {
      const ins = ctx!.db.prepare(
        `INSERT INTO highlights (id, video_path, original_text, explanation, status)
         VALUES (?, ?, ?, 'x', ?)`
      );
      ins.run('1', '/v/a.mp4', 'w1', 'learning');
      ins.run('2', '/v/a.mp4', 'w2', 'learning');
      ins.run('3', '/v/a.mp4', 'w3', 'mastered');
      ins.run('4', '/v/a.mp4', 'w4', 'archived');
      ins.run('5', '/v/b.mp4', 'w5', 'reviewed');

      const stats = invoke('getHighlightsStats');
      expect(stats.error).toBeUndefined();
      expect(stats.totalHighlights).toBe(5);
      expect(stats.masteredHighlights).toBe(1);
      expect(stats.archivedHighlights).toBe(1);
      expect(stats.totalVideos).toBe(2);
      expect(stats.learningHighlights).toBe(2);
      expect(stats.dueHighlights).toBe(4);
    });

    it('25 张到期卡片统计与分页使用同一条件，归档和未到期卡片不计入', () => {
      const seed = ctx!.db.prepare('INSERT INTO highlights(id, video_path, original_text, status, next_review) VALUES (?, ?, ?, ?, ?)');
      for (let i = 0; i < 25; i++) seed.run(`due-${i}`, '/movie.mp4', `word ${i}`, i % 2 ? 'reviewed' : 'learning', null);
      seed.run('archived', '/movie.mp4', 'archived', 'archived', null);
      seed.run('future', '/movie.mp4', 'future', 'mastered', '2099-01-01 00:00:00');
      const first = invoke('getDueHighlights', { limit: 20 });
      expect(first).toHaveLength(20);
      expect(invoke('getHighlightsStats').dueHighlights).toBe(25);
      first.forEach((card: { id: string }) => expect(invoke('submitReview', { id: card.id, quality: 2 }).success).toBe(true));
      expect(invoke('getDueHighlights', { limit: 20 })).toHaveLength(5);
      expect(invoke('getHighlightsStats').dueHighlights).toBe(5);
    });

    it('同一卡片跨天复习保留两条审计日志，并按本地日统计连续天数', () => {
      const result = invoke('createHighlight', { video_path: '/movie.mp4', original_text: 'one sentence' });
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);
      ctx!.db.prepare('UPDATE highlights SET last_review = ? WHERE id = ?').run(yesterday.toISOString(), result.id);
      initializeDatabase(ctx!.db);
      initializeDatabase(ctx!.db);
      expect(invoke('submitReview', { id: result.id, quality: 2 }).success).toBe(true);
      expect(invoke('getHighlightsStats')).toMatchObject({ todayReviewed: 1, streakDays: 2 });
      const logs = ctx!.db.prepare('SELECT reviewed_at, quality, source, before_srs, after_srs FROM review_logs WHERE highlight_id = ? ORDER BY reviewed_at').all(result.id);
      expect(logs).toHaveLength(2);
      expect(logs[0]).toMatchObject({ source: 'legacy', quality: null });
      expect(logs[1]).toMatchObject({ source: 'review', quality: 2 });
      expect(JSON.parse(logs[1].before_srs)).toMatchObject({ repetitions: 0 });
      expect(JSON.parse(logs[1].after_srs)).toMatchObject({ repetitions: 1 });
      expect(invoke('submitReview', { id: result.id, quality: 9 }).error).toBeDefined();
      expect(ctx!.db.prepare('SELECT count(*) as count FROM review_logs WHERE highlight_id = ?').get(result.id).count).toBe(2);
    });
  });
});
