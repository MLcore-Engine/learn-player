/** @jest-environment node */
const crypto = require('crypto');
const {
  createSseParser,
  collectAsrEvents,
  buildCuesFromDeltas,
  planChunks,
  deriveAsrEndpoint,
  buildAsrCacheKey,
  planAsrCachePrune,
  ASR_CACHE_MAX_AGE_MS
} = require('./asr');

function delta(text, start_time, end_time) {
  return { type: 'transcript.text.delta', delta: text, start_time, end_time };
}

describe('StepFun ASR SSE parsing', () => {
  it('parses data events across arbitrary chunks and ignores blanks/[DONE]', () => {
    const parser = createSseParser();
    const events = [];
    const wire = [
      ': keepalive\n\n',
      'data: {"type":"transcript.text.delta","delta":"I ","start_time":0,"end_time":80}\n\n',
      'data:{"type":"transcript.text.delta","delta":"like movies.","start_time":80,"end_time":520}\n\n',
      'data: {"type":"transcript.text.done","text":"I like movies."}\n\n',
      'data: [DONE]\n\n'
    ].join('');

    for (let index = 0; index < wire.length; index += 7) {
      events.push(...parser.push(wire.slice(index, index + 7)));
    }
    events.push(...parser.end());

    expect(events.map((event) => event.type)).toEqual([
      'transcript.text.delta',
      'transcript.text.delta',
      'transcript.text.done'
    ]);
    expect(collectAsrEvents(events)).toEqual({
      deltas: [delta('I ', 0, 80), delta('like movies.', 80, 520)],
      text: 'I like movies.',
      error: null,
      done: true
    });
  });

  it('supports CRLF separators and multi-line data payloads', () => {
    const parser = createSseParser();
    const events = [
      ...parser.push('data: {"type":"transcript.text.done",\r\ndata: "text":"ok"}\r\n\r\n'),
      ...parser.end()
    ];
    expect(events).toEqual([{ type: 'transcript.text.done', text: 'ok' }]);
  });

  it('collects SSE error events and marks malformed JSON', () => {
    const parser = createSseParser();
    const events = parser.push('data: {"type":"error","message":"quota exceeded"}\n\ndata: not-json\n\n');
    expect(collectAsrEvents(events)).toMatchObject({
      error: 'quota exceeded',
      done: false
    });
    expect(collectAsrEvents([{ type: 'invalid', raw: 'not-json' }]).error)
      .toBe('ASR 返回了无法解析的事件');
    expect(parser.end()).toEqual([]);
  });
});

describe('buildCuesFromDeltas', () => {
  it('breaks sentences at English punctuation and trims whitespace', () => {
    const cues = buildCuesFromDeltas([
      delta('Hello ', 0, 300),
      delta('world.', 300, 700),
      delta('How ', 700, 1000),
      delta('are you?', 1000, 1800)
    ]);
    expect(cues).toEqual([
      { start: 0, end: 0.7, text: 'Hello world.' },
      { start: 0.7, end: 1.8, text: 'How are you?' }
    ]);
  });

  it('breaks at Chinese sentence punctuation and handles multiple sentences in one delta', () => {
    const cues = buildCuesFromDeltas([
      delta('你好。世界！', 0, 2000),
      delta('好吗？', 2000, 3000)
    ]);
    expect(cues.map((cue) => cue.text)).toEqual(['你好。', '世界！', '好吗？']);
    expect(cues.every((cue) => cue.end > cue.start)).toBe(true);
  });

  it('splits a single overlong token at the character limit without losing text', () => {
    const text = 'a'.repeat(200);
    const cues = buildCuesFromDeltas([delta(text, 0, 4000)], { maxChars: 84 });
    expect(cues).toHaveLength(3);
    expect(cues.map((cue) => cue.text).join('')).toBe(text);
    expect(cues.every((cue) => Array.from(cue.text).length <= 84)).toBe(true);
    expect(cues.every((cue, index) => index === 0 || cues[index - 1].end <= cue.start)).toBe(true);
  });

  it('splits cues that exceed the maximum duration', () => {
    const cues = buildCuesFromDeltas([
      delta('one two three four five six seven eight nine ten', 0, 10000)
    ], { maxChars: 84, maxDuration: 2 });
    expect(cues.length).toBeGreaterThan(1);
    expect(cues.every((cue) => cue.end - cue.start <= 2.001)).toBe(true);
    expect(cues.map((cue) => cue.text).join(' ')).toBe('one two three four five six seven eight nine ten');
  });

  it('applies a chunk offset in seconds', () => {
    const cues = buildCuesFromDeltas([delta('Offset sentence.', 100, 900)], { offsetSeconds: 300 });
    expect(cues).toEqual([{ start: 300.1, end: 300.9, text: 'Offset sentence.' }]);
  });

  it('sorts cues and repairs overlapping timestamps', () => {
    const cues = buildCuesFromDeltas([
      delta('Second.', 1500, 2500),
      delta('First.', 0, 2000)
    ]);
    expect(cues.map((cue) => cue.text)).toEqual(['First.', 'Second.']);
    expect(cues[0].end).toBeLessThanOrEqual(cues[1].start);
    expect(cues.every((cue) => cue.end > cue.start)).toBe(true);
  });

  it('filters empty text and repairs invalid timestamps', () => {
    const cues = buildCuesFromDeltas([
      delta('   ', 0, 100),
      delta('Valid.', 500, 400),
      { type: 'transcript.text.delta', delta: 'Fallback.' }
    ]);
    expect(cues).toHaveLength(2);
    expect(cues.map((cue) => cue.text)).toEqual(['Valid.', 'Fallback.']);
    expect(cues.every((cue) => Number.isFinite(cue.start) && cue.end > cue.start)).toBe(true);
  });
});

describe('planChunks', () => {
  it('uses 300 second chunks and truncates the final chunk', () => {
    expect(planChunks(650)).toEqual([
      { start: 0, duration: 300 },
      { start: 300, duration: 300 },
      { start: 600, duration: 50 }
    ]);
  });

  it('supports custom sizes and invalid durations', () => {
    expect(planChunks(10, 4)).toEqual([
      { start: 0, duration: 4 },
      { start: 4, duration: 4 },
      { start: 8, duration: 2 }
    ]);
    expect(planChunks(0)).toEqual([]);
    expect(planChunks(-1)).toEqual([]);
    expect(planChunks(Number.NaN)).toEqual([]);
  });
});

describe('ASR endpoint and cache key', () => {
  it('derives both regular and Step Plan ASR endpoints', () => {
    expect(deriveAsrEndpoint('https://api.stepfun.com/v1/chat/completions'))
      .toBe('https://api.stepfun.com/v1/audio/asr/sse');
    expect(deriveAsrEndpoint('https://api.stepfun.com/step_plan/v1/chat/completions/'))
      .toBe('https://api.stepfun.com/step_plan/v1/audio/asr/sse');
  });

  it('is stable for identical inputs and changes with every cache identity field', () => {
    const input = {
      videoPath: '/tmp/movie.mp4',
      size: 1234,
      mtimeMs: 5678,
      model: 'stepaudio-2.5-asr',
      language: 'en',
      startTime: 0,
      duration: 300
    };
    const key = buildAsrCacheKey(input);
    const expected = crypto.createHash('sha256')
      .update('/tmp/movie.mp412345678stepaudio-2.5-asren0300')
      .digest('hex');
    expect(key).toBe(expected);
    expect(buildAsrCacheKey({ ...input })).toBe(key);
    expect(buildAsrCacheKey({ ...input, videoPath: '/tmp/other.mp4' })).not.toBe(key);
    expect(buildAsrCacheKey({ ...input, size: 1235 })).not.toBe(key);
    expect(buildAsrCacheKey({ ...input, mtimeMs: 5679 })).not.toBe(key);
    expect(buildAsrCacheKey({ ...input, model: 'stepaudio-3-asr-max' })).not.toBe(key);
    expect(buildAsrCacheKey({ ...input, language: 'zh' })).not.toBe(key);
    expect(buildAsrCacheKey({ ...input, startTime: 10 })).not.toBe(key);
    expect(buildAsrCacheKey({ ...input, duration: 301 })).not.toBe(key);
  });
});

describe('ASR cache retention', () => {
  const now = 1_700_000_000_000;
  const entry = (name, ageMs, size = 1024) => ({
    path: `/cache/${name}.json`,
    size,
    mtimeMs: now - ageMs
  });

  it('deletes entries older than the TTL', () => {
    const fresh = entry('fresh', 1000);
    const stale = entry('stale', ASR_CACHE_MAX_AGE_MS + 1000);
    expect(planAsrCachePrune([fresh, stale], { now })).toEqual([stale.path]);
  });

  it('caps the number of entries, evicting the oldest first', () => {
    const entries = [
      entry('oldest', 5000),
      entry('middle', 4000),
      entry('newest', 3000)
    ];
    expect(planAsrCachePrune(entries, { now, maxEntries: 2 })).toEqual(['/cache/oldest.json']);
  });

  it('caps total size and never evicts the entry just written', () => {
    const entries = [
      entry('old', 5000, 40),
      entry('new', 1000, 40)
    ];
    expect(planAsrCachePrune(entries, { now, maxBytes: 50, keepPath: '/cache/new.json' }))
      .toEqual(['/cache/old.json']);
  });

  it('keeps everything when within all limits and tolerates junk', () => {
    expect(planAsrCachePrune([entry('a', 10)], { now })).toEqual([]);
    expect(planAsrCachePrune(null, { now })).toEqual([]);
    expect(planAsrCachePrune([null, { path: 42 }], { now })).toEqual([]);
  });
});
