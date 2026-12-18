/**
 * StepFun ASR orchestration for videos without subtitles.
 *
 * This module deliberately loads axios/fluent-ffmpeg lazily: the SSE/cue/cache
 * helpers below remain pure and can be tested without native modules or network.
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { StringDecoder } = require('string_decoder');

const DEFAULT_ASR_MODEL = 'stepaudio-2.5-asr';
const DEFAULT_ASR_LANGUAGE = 'en';
const DEFAULT_CHUNK_SECONDS = 300;
const DEFAULT_MAX_CUE_CHARS = 84;
const DEFAULT_MAX_CUE_DURATION = 7;
const MIN_CUE_DURATION = 0.001;
const MAX_AUDIO_BYTES = 20 * 1024 * 1024; // 300s @ 32kbps is ~1.2MB.
const ASR_CACHE_VERSION = 1;

class AsrCanceledError extends Error {
  constructor() {
    super('ASR 转写已取消');
    this.name = 'AsrCanceledError';
  }
}

function isCanceled(options = {}) {
  return Boolean(options.signal?.aborted || options.isCanceled?.());
}

function throwIfCanceled(options = {}) {
  if (isCanceled(options)) throw new AsrCanceledError();
}

function reportProgress(options, phase, values = {}) {
  if (typeof options.onProgress !== 'function') return;
  try {
    options.onProgress({
      requestId: options.requestId || '',
      phase,
      chunkIndex: 0,
      totalChunks: 0,
      percent: 0,
      ...values
    });
  } catch (error) {
    console.warn('【ASR】进度回调失败:', error?.message || error);
  }
}

/**
 * Incremental SSE parser. It accepts LF/CRLF/CR event separators, data lines,
 * comments and arbitrary chunk boundaries. [DONE] and empty events are ignored.
 * Malformed JSON is returned as { type: 'invalid', raw } so callers can surface
 * a useful error instead of silently losing a response.
 */
function createSseParser() {
  let buffer = '';

  const parseEvent = (rawEvent) => {
    const dataLines = [];
    for (const line of rawEvent.split(/\r\n|\r|\n/)) {
      if (!line || line.startsWith(':')) continue;
      if (!line.startsWith('data:')) continue;
      let value = line.slice(5);
      if (value.startsWith(' ')) value = value.slice(1);
      dataLines.push(value);
    }
    const data = dataLines.join('\n').trim();
    if (!data || data === '[DONE]') return null;
    try {
      return JSON.parse(data);
    } catch (_) {
      return { type: 'invalid', raw: data };
    }
  };

  const drain = (final = false) => {
    const events = [];
    if (final) {
      if (buffer) {
        const event = parseEvent(buffer);
        if (event) events.push(event);
        buffer = '';
      }
      return events;
    }

    let separator;
    while ((separator = /\r\n\r\n|\n\n|\r\r/.exec(buffer))) {
      const rawEvent = buffer.slice(0, separator.index);
      buffer = buffer.slice(separator.index + separator[0].length);
      const event = parseEvent(rawEvent);
      if (event) events.push(event);
    }
    return events;
  };

  return {
    push(chunk) {
      buffer += String(chunk);
      return drain(false);
    },
    end() {
      return drain(true);
    }
  };
}

/** Reduce parsed SSE events to the three shapes emitted by StepFun ASR. */
function collectAsrEvents(events) {
  const collected = { deltas: [], text: '', error: null, done: false };
  for (const event of Array.isArray(events) ? events : []) {
    if (!event || typeof event !== 'object') continue;
    if (event.type === 'transcript.text.delta') {
      if (typeof event.delta === 'string' && event.delta.length > 0) {
        collected.deltas.push(event);
      }
    } else if (event.type === 'transcript.text.done') {
      collected.done = true;
      if (typeof event.text === 'string') collected.text = event.text;
    } else if (event.type === 'error') {
      collected.error = typeof event.message === 'string' ? event.message : '未知 ASR 错误';
    } else if (event.type === 'invalid') {
      if (!collected.error) collected.error = 'ASR 返回了无法解析的事件';
    }
  }
  return collected;
}

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function roundTime(value) {
  return Math.round(value * 1000) / 1000;
}

function splitAtSentenceEnd(text) {
  const parts = [];
  const sentenceEnd = /[.!?。！？][”’"')\]]*/g;
  let consumed = 0;
  let match;
  while ((match = sentenceEnd.exec(text))) {
    const end = match.index + match[0].length;
    const part = text.slice(consumed, end);
    if (part.trim()) parts.push({ text: part, startIndex: consumed, endIndex: end });
    consumed = end;
  }
  const rest = text.slice(consumed);
  if (rest.trim()) parts.push({ text: rest, startIndex: consumed, endIndex: text.length });
  return parts;
}

/** Hard-split a single token that cannot fit within either cue limit. */
function hardSplitTimedText(text, start, end, maxChars, maxDuration) {
  const characters = Array.from(text);
  if (characters.length === 0) return [];
  if (end <= start) end = start + MIN_CUE_DURATION;
  const step = (end - start) / characters.length;
  const pieces = [];
  let piece = '';
  let pieceStart = start;

  for (let index = 0; index < characters.length; index += 1) {
    piece += characters[index];
    const pieceEnd = start + (index + 1) * step;
    const reachedCharLimit = Array.from(piece).length >= maxChars;
    const reachedDurationLimit = pieceEnd - pieceStart >= maxDuration;
    if (reachedCharLimit || reachedDurationLimit || index === characters.length - 1) {
      if (piece.trim()) pieces.push({ text: piece, start: pieceStart, end: pieceEnd });
      piece = '';
      pieceStart = pieceEnd;
    }
  }
  return pieces;
}

/** Split timed text at word boundaries where possible, then enforce both caps. */
function splitTimedText(text, start, end, maxChars, maxDuration) {
  const characters = Array.from(text);
  if (characters.length === 0) return [];
  if (end <= start) end = start + MIN_CUE_DURATION;
  const step = (end - start) / characters.length;
  const pieces = [];
  let current = null;
  let characterOffset = 0;

  const flush = () => {
    if (current?.text.trim()) pieces.push(current);
    current = null;
  };

  for (const match of text.matchAll(/\S+|\s+/g)) {
    const token = match[0];
    const tokenLength = Array.from(token).length;
    const tokenStart = start + characterOffset * step;
    const tokenEnd = start + (characterOffset + tokenLength) * step;
    characterOffset += tokenLength;

    if (tokenLength > maxChars || tokenEnd - tokenStart > maxDuration) {
      flush();
      pieces.push(...hardSplitTimedText(token, tokenStart, tokenEnd, maxChars, maxDuration));
      continue;
    }

    const currentLength = current ? Array.from(current.text).length : 0;
    if (current && (currentLength + tokenLength > maxChars || tokenEnd - current.start > maxDuration)) {
      flush();
    }
    if (!current) current = { text: token, start: tokenStart, end: tokenEnd };
    else {
      current.text += token;
      current.end = tokenEnd;
    }
  }
  flush();
  return pieces;
}

function sortAndNormalizeCues(cues, maxDuration) {
  const normalized = cues
    .filter((cue) => cue && typeof cue.text === 'string' && cue.text.trim())
    .map((cue) => ({
      start: Number.isFinite(cue.start) ? Math.max(0, cue.start) : 0,
      end: Number.isFinite(cue.end) ? cue.end : 0,
      text: cue.text.replace(/\s+/g, ' ').trim()
    }))
    .filter((cue) => cue.text)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  let previousEnd = 0;
  for (const cue of normalized) {
    cue.start = roundTime(Math.max(cue.start, previousEnd));
    cue.end = roundTime(Math.max(cue.end, cue.start + MIN_CUE_DURATION));
    // Overlapping ASR timestamps must not make a cue exceed the duration cap.
    cue.end = roundTime(Math.min(cue.end, cue.start + maxDuration));
    if (cue.end <= cue.start) cue.end = roundTime(cue.start + MIN_CUE_DURATION);
    previousEnd = cue.end;
  }
  return normalized;
}

/**
 * Merge word-level StepFun deltas into flat subtitle cues (seconds).
 * Sentence-ending punctuation always closes a cue. Long sentences are split at
 * maxChars/maxDuration, with timestamps apportioned across the split text.
 */
function buildCuesFromDeltas(deltas, options = {}) {
  const maxChars = Math.floor(positiveNumber(options.maxChars, DEFAULT_MAX_CUE_CHARS));
  const maxDuration = positiveNumber(options.maxDuration, DEFAULT_MAX_CUE_DURATION);
  const offsetSeconds = Number.isFinite(Number(options.offsetSeconds)) ? Number(options.offsetSeconds) : 0;
  const defaultDuration = positiveNumber(options.durationSeconds, 1);
  const source = (Array.isArray(deltas) ? deltas : [])
    .filter((delta) => delta && typeof delta.delta === 'string' && delta.delta.trim())
    .map((delta, index) => ({ delta, index }))
    .sort((a, b) => {
      const aStart = Number(a.delta.start_time ?? a.delta.startTime);
      const bStart = Number(b.delta.start_time ?? b.delta.startTime);
      const aOrder = Number.isFinite(aStart) ? aStart : Number.MAX_SAFE_INTEGER;
      const bOrder = Number.isFinite(bStart) ? bStart : Number.MAX_SAFE_INTEGER;
      return aOrder - bOrder || a.index - b.index;
    });

  const cues = [];
  let current = null;
  let cursor = offsetSeconds;

  const flush = () => {
    if (!current) return;
    if (current.text.trim()) {
      cues.push({ start: current.start, end: current.end, text: current.text });
    }
    current = null;
  };

  const addPiece = (text, start, end) => {
    for (const piece of splitTimedText(text, start, end, maxChars, maxDuration)) {
      const pieceLength = Array.from(piece.text).length;
      const currentLength = current ? Array.from(current.text).length : 0;
      const exceedsChars = current && currentLength + pieceLength > maxChars;
      const exceedsDuration = current && piece.end - current.start > maxDuration;
      if (exceedsChars || exceedsDuration) flush();

      if (!current) current = { start: piece.start, end: piece.end, text: piece.text };
      else {
        current.text += piece.text;
        current.end = Math.max(current.end, piece.end);
      }
    }
  };

  for (const { delta } of source) {
    const rawStart = Number(delta.start_time ?? delta.startTime);
    const rawEnd = Number(delta.end_time ?? delta.endTime);
    let start = Number.isFinite(rawStart) ? offsetSeconds + rawStart / 1000 : cursor;
    let end = Number.isFinite(rawEnd) ? offsetSeconds + rawEnd / 1000 : start + Math.max(0.2, delta.delta.length * 0.06);
    start = Math.max(offsetSeconds, start, current ? current.end : offsetSeconds);
    if (end <= start) end = start + Math.max(MIN_CUE_DURATION, Math.min(defaultDuration, Math.max(0.2, delta.delta.length * 0.06)));
    cursor = Math.max(cursor, end);

    for (const sentence of splitAtSentenceEnd(delta.delta)) {
      const sentenceLength = Array.from(sentence.text).length;
      const deltaLength = Array.from(delta.delta).length || sentenceLength;
      const span = end - start;
      const sentenceStart = start + span * (Array.from(delta.delta.slice(0, sentence.startIndex)).length / deltaLength);
      const sentenceEnd = start + span * (Array.from(delta.delta.slice(0, sentence.endIndex)).length / deltaLength);
      addPiece(sentence.text, sentenceStart, sentenceEnd);
      if (/[.!?。！？][”’"')\]]*$/.test(sentence.text)) flush();
    }
  }
  flush();
  return sortAndNormalizeCues(cues, maxDuration);
}

/** Plan fixed-size audio chunks; the final chunk is truncated to the media end. */
function planChunks(durationSeconds, chunkSeconds = DEFAULT_CHUNK_SECONDS) {
  const duration = Number(durationSeconds);
  const size = positiveNumber(chunkSeconds, DEFAULT_CHUNK_SECONDS);
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const count = Math.ceil(duration / size);
  return Array.from({ length: count }, (_, index) => {
    const start = index * size;
    return { start, duration: Math.min(size, duration - start) };
  });
}

/** Derive the ASR SSE endpoint from either /v1 or /step_plan/v1 chat URLs. */
function deriveAsrEndpoint(modelUrl) {
  const trimmed = typeof modelUrl === 'string' ? modelUrl.trim() : '';
  const base = (trimmed || 'https://api.stepfun.com/v1/chat/completions')
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '');
  return `${base}/audio/asr/sse`;
}

/** Stable cache identity for a file version, model/language and requested range. */
function buildAsrCacheKey({ videoPath, size, mtimeMs, model, language, startTime = 0, duration }) {
  const identity = [
    videoPath,
    size,
    mtimeMs,
    model || DEFAULT_ASR_MODEL,
    language || DEFAULT_ASR_LANGUAGE,
    startTime,
    duration
  ].join('');
  return crypto.createHash('sha256').update(identity).digest('hex');
}

function getAsrCachePath(cacheKey, cacheDir) {
  return path.join(cacheDir || path.join(os.tmpdir(), 'lep-asr-cache'), `${cacheKey}.json`);
}

async function readAsrCache(cacheKey, cacheDir) {
  const cachePath = getAsrCachePath(cacheKey, cacheDir);
  try {
    const cached = JSON.parse(await fs.promises.readFile(cachePath, 'utf8'));
    if (cached.version !== ASR_CACHE_VERSION || !Array.isArray(cached.cues)) return null;
    const cues = sortAndNormalizeCues(cached.cues, DEFAULT_MAX_CUE_DURATION);
    if (!cues.length && cached.cues.length) return null;
    return {
      success: true,
      cues,
      text: typeof cached.text === 'string' ? cached.text : '',
      cached: true,
      model: cached.model || DEFAULT_ASR_MODEL,
      chunks: Number.isFinite(cached.chunks) ? cached.chunks : 0
    };
  } catch (_) {
    return null;
  }
}

async function writeAsrCache(cacheKey, result, cacheDir) {
  const cachePath = getAsrCachePath(cacheKey, cacheDir);
  const tempPath = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.promises.mkdir(path.dirname(cachePath), { recursive: true });
    await fs.promises.writeFile(tempPath, JSON.stringify({
      version: ASR_CACHE_VERSION,
      cues: result.cues,
      text: result.text,
      model: result.model,
      chunks: result.chunks
    }), 'utf8');
    await fs.promises.rename(tempPath, cachePath);
    // Retention: expire old entries and cap count/size so the cache cannot grow forever.
    await pruneAsrCache(cacheDir, { keepPath: cachePath });
  } catch (error) {
    // A cache write failure must not discard an already-paid transcription.
    console.warn('【ASR】写入缓存失败:', error?.message || error);
    try { await fs.promises.unlink(tempPath); } catch (_) {}
  }
}

/** Cache retention policy: entries expire after 30 days, capped at 200 files / 64 MB. */
const ASR_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const ASR_CACHE_MAX_ENTRIES = 200;
const ASR_CACHE_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Pure planner: decide which cache files to delete.
 * @param {Array<{path:string,size:number,mtimeMs:number}>} entries
 * @param {{now?:number,maxAgeMs?:number,maxEntries?:number,maxBytes?:number,keepPath?:string}} options
 * @returns {string[]} paths to delete, oldest first
 */
function planAsrCachePrune(entries, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const maxAgeMs = Number.isFinite(options.maxAgeMs) ? options.maxAgeMs : ASR_CACHE_MAX_AGE_MS;
  const maxEntries = Number.isFinite(options.maxEntries) ? options.maxEntries : ASR_CACHE_MAX_ENTRIES;
  const maxBytes = Number.isFinite(options.maxBytes) ? options.maxBytes : ASR_CACHE_MAX_BYTES;
  const keepPath = options.keepPath || null;

  const valid = (entries || []).filter((entry) => entry && typeof entry.path === 'string');
  const doomed = new Set();
  let kept = [];

  for (const entry of valid) {
    const expired = Number.isFinite(entry.mtimeMs) && now - entry.mtimeMs > maxAgeMs;
    if (expired && entry.path !== keepPath) {
      doomed.add(entry.path);
    } else {
      kept.push(entry);
    }
  }

  // Oldest first; the entry we just wrote is never evicted.
  kept = kept.sort((a, b) => (a.mtimeMs || 0) - (b.mtimeMs || 0));
  let totalBytes = kept.reduce((sum, entry) => sum + (Number.isFinite(entry.size) ? entry.size : 0), 0);

  for (const entry of kept) {
    const overCount = kept.length - doomed.size > maxEntries;
    const overBytes = totalBytes > maxBytes;
    if (!overCount && !overBytes) break;
    if (entry.path === keepPath) continue;
    doomed.add(entry.path);
    totalBytes -= Number.isFinite(entry.size) ? entry.size : 0;
  }

  return [...doomed];
}

/** Best-effort prune; never throws and never removes the entry just written. */
async function pruneAsrCache(cacheDir, options = {}) {
  const dir = cacheDir || path.join(os.tmpdir(), 'lep-asr-cache');
  try {
    const names = await fs.promises.readdir(dir);
    const entries = [];
    for (const name of names) {
      if (!name.endsWith('.json') && !name.endsWith('.tmp')) continue;
      const filePath = path.join(dir, name);
      try {
        const stat = await fs.promises.stat(filePath);
        if (!stat.isFile()) continue;
        entries.push({ path: filePath, size: stat.size, mtimeMs: stat.mtimeMs });
      } catch (_) { /* raced with another process */ }
    }
    const doomed = planAsrCachePrune(entries, options);
    for (const filePath of doomed) {
      try { await fs.promises.unlink(filePath); } catch (_) { /* ignore */ }
    }
    return doomed.length;
  } catch (_) {
    return 0;
  }
}

function probeVideoInfo(videoPath, options = {}) {
  throwIfCanceled(options);
  // ffmpeg-only bundle: no ffprobe available, so parse `ffmpeg -i` stderr.
  const { probeMedia } = require('./mediaProbe');
  return probeMedia(videoPath).then((info) => {
    if (isCanceled(options)) throw new AsrCanceledError();
    return { duration: info.duration, hasAudio: info.hasAudio, metadata: info };
  }).catch((error) => {
    if (error instanceof AsrCanceledError) throw error;
    throw new Error(`无法读取视频信息：${error.message || error}`);
  });
}

function extractAudioChunk(videoPath, outputPath, { start, duration, signal, isCanceled: canceledChecker } = {}) {
  const options = { signal, isCanceled: canceledChecker };
  throwIfCanceled(options);
  const { ffmpeg } = require('./media/ffmpeg');

  return new Promise((resolve, reject) => {
    let settled = false;
    let command;
    let idleTimer = null;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(outputPath);
    };
    const onAbort = () => {
      try { command?.kill('SIGTERM'); } catch (_) {}
      finish(new AsrCanceledError());
    };

    try {
      command = ffmpeg(videoPath)
        .seek(start)
        .duration(duration)
        .outputOptions(['-vn', '-ac', '1', '-ar', '16000', '-b:a', '32k', '-f', 'mp3'])
        .on('error', (error) => {
          if (isCanceled(options)) return finish(new AsrCanceledError());
          finish(new Error(`提取音频失败：${error.message || error}`));
        })
        .on('end', () => finish());
      command.output(outputPath);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (isCanceled(options)) return onAbort();
      idleTimer = setTimeout(() => {
        try { command.kill('SIGTERM'); } catch (_) {}
        finish(new Error('提取音频超时，请重试'));
      }, 120000);
      command.run();
    } catch (error) {
      finish(new Error(`提取音频失败：${error.message || error}`));
    }
  });
}

function apiErrorMessage(body) {
  let text = typeof body === 'string' ? body : '';
  if (!text && body && typeof body === 'object') {
    text = body?.error?.message || body?.message || body?.error || JSON.stringify(body);
  }
  if (!text) return '';
  try {
    const parsed = JSON.parse(text);
    text = parsed?.error?.message || parsed?.message || parsed?.error || text;
  } catch (_) {}
  return String(text).replace(/\s+/g, ' ').trim().slice(0, 400);
}

async function readErrorBody(stream) {
  if (!stream) return '';
  if (typeof stream === 'string' || Buffer.isBuffer(stream)) return stream.toString('utf8');
  if (typeof stream.on !== 'function') return String(stream);
  return new Promise((resolve) => {
    let body = '';
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(body);
    };
    const timer = setTimeout(finish, 5000);
    stream.on('data', (chunk) => {
      body += chunk.toString('utf8');
      if (body.length > 4096) {
        body = body.slice(0, 4096);
        try { stream.destroy(); } catch (_) {}
        finish();
      }
    });
    stream.on('end', finish);
    stream.on('close', finish);
    stream.on('error', finish);
  });
}

function asrHttpError(status, body) {
  const detail = apiErrorMessage(body);
  if (status === 401 || status === 403) {
    return `ASR 鉴权失败（HTTP ${status}），请检查 API Key${detail ? `：${detail}` : ''}`;
  }
  if (status === 429) {
    return `ASR 请求过于频繁或额度不足（HTTP 429）${detail ? `：${detail}` : '，请稍后重试'}`;
  }
  if (status >= 500) {
    return `ASR 服务暂时不可用（HTTP ${status}），请稍后重试${detail ? `：${detail}` : ''}`;
  }
  return `ASR 请求失败（HTTP ${status}）${detail ? `：${detail}` : ''}`;
}

function asrNetworkError(error, signal) {
  if (signal?.aborted || error?.name === 'CanceledError' || error?.name === 'AbortError' || error?.code === 'ERR_CANCELED') {
    return new AsrCanceledError();
  }
  if (error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT') {
    return new Error('ASR 请求超时，请稍后重试');
  }
  if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET'].includes(error?.code)) {
    return new Error(`无法连接 ASR 服务：${error.message || error.code}`);
  }
  return new Error(`ASR 请求失败：${error?.message || error}`);
}

async function transcribeAudioChunk(audioPath, options = {}) {
  throwIfCanceled(options);
  const axios = require('axios');
  const audio = await fs.promises.readFile(audioPath);
  throwIfCanceled(options);
  if (audio.length > MAX_AUDIO_BYTES) {
    throw new Error('音频文件过大（超过 20MB），请缩短转写范围后重试');
  }
  const base64 = audio.toString('base64');
  if (base64.length > 28 * 1024 * 1024) {
    throw new Error('Base64 音频数据过大，请缩短转写范围后重试');
  }

  const model = options.model || DEFAULT_ASR_MODEL;
  const language = options.language || DEFAULT_ASR_LANGUAGE;
  const endpoint = options.endpoint || deriveAsrEndpoint();
  const body = {
    audio: {
      data: base64,
      input: {
        transcription: {
          model,
          language,
          enable_itn: true,
          enable_timestamp: true
        },
        format: { type: 'mp3' }
      }
    }
  };

  let response;
  try {
    response = await axios.post(endpoint, body, {
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${options.apiKey}`
      },
      responseType: 'stream',
      timeout: 120000,
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      validateStatus: () => true,
      signal: options.signal
    });
  } catch (error) {
    throw asrNetworkError(error, options.signal);
  }
  throwIfCanceled(options);

  if (response.status < 200 || response.status >= 300) {
    const errorBody = await readErrorBody(response.data);
    throwIfCanceled(options);
    throw new Error(asrHttpError(response.status, errorBody));
  }

  const stream = response.data;
  const parser = createSseParser();
  const decoder = new StringDecoder('utf8');
  const collected = { deltas: [], text: '', error: null, done: false };
  const consume = (events) => {
    const summary = collectAsrEvents(events);
    collected.deltas.push(...summary.deltas);
    if (summary.done) {
      collected.done = true;
      collected.text = summary.text;
    }
    if (summary.error && !collected.error) collected.error = summary.error;
  };

  try {
    if (stream && typeof stream[Symbol.asyncIterator] === 'function') {
      for await (const chunk of stream) {
        throwIfCanceled(options);
        consume(parser.push(decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))));
        if (collected.error) throw new Error(`ASR 转写失败：${collected.error}`);
      }
      consume(parser.push(decoder.end()));
      consume(parser.end());
    } else {
      // Useful for non-streaming adapters and tests; production axios uses a Readable.
      const text = Buffer.isBuffer(stream) ? stream.toString('utf8') : String(stream || '');
      consume(parser.push(text));
      consume(parser.end());
    }
  } catch (error) {
    try { stream?.destroy?.(); } catch (_) {}
    if (isCanceled(options) || error instanceof AsrCanceledError) throw new AsrCanceledError();
    if (error?.message?.startsWith('ASR 转写失败：')) throw error;
    throw new Error(`读取 ASR 响应失败：${error?.message || error}`);
  }

  throwIfCanceled(options);
  if (collected.error) throw new Error(`ASR 转写失败：${collected.error}`);
  const deltaText = collected.deltas.map((delta) => delta.delta).join('');
  const text = (collected.text || deltaText).replace(/\s+/g, ' ').trim();
  if (!text && !collected.deltas.length) {
    throw new Error('未识别到语音内容，请确认视频包含人声并重试');
  }
  return { deltas: collected.deltas, text };
}

/**
 * Probe -> plan -> extract -> ASR -> merge -> cache. All operational failures are
 * returned as { success:false, error }; cancellation is { success:false,canceled:true }.
 */
async function transcribeVideo(options = {}) {
  const videoPath = options.videoPath;
  const model = options.model || DEFAULT_ASR_MODEL;
  const language = options.language || DEFAULT_ASR_LANGUAGE;
  const requestedStart = Number(options.startTime ?? 0);
  const requestedDuration = options.duration === undefined || options.duration === null ? null : Number(options.duration);
  const chunkSeconds = positiveNumber(options.chunkSeconds, DEFAULT_CHUNK_SECONDS);
  let tempDir = null;

  try {
    if (typeof videoPath !== 'string' || !videoPath.trim()) {
      throw new Error('videoPath 必填');
    }
    if (!Number.isFinite(requestedStart) || requestedStart < 0) {
      throw new Error('startTime 必须是大于等于 0 的秒数');
    }
    if (requestedDuration !== null && (!Number.isFinite(requestedDuration) || requestedDuration <= 0)) {
      throw new Error('duration 必须是大于 0 的秒数');
    }
    throwIfCanceled(options);
    reportProgress(options, 'probe', { percent: 0, message: '正在检测视频时长和音轨' });

    let stat;
    try {
      stat = await fs.promises.stat(videoPath);
    } catch (error) {
      throw new Error(`视频文件不存在或无法读取：${videoPath}`);
    }
    if (!stat.isFile()) throw new Error('videoPath 不是有效的视频文件');
    throwIfCanceled(options);

    const probe = await probeVideoInfo(videoPath, options);
    throwIfCanceled(options);
    if (!probe.hasAudio) throw new Error('该视频没有音轨，无法自动转写字幕');
    if (!Number.isFinite(probe.duration) || probe.duration <= 0) {
      throw new Error('无法获取有效的视频时长');
    }
    if (requestedStart >= probe.duration) {
      throw new Error('startTime 超出视频时长，请选择有效的转写起点');
    }
    const availableDuration = Math.max(0, probe.duration - requestedStart);
    const duration = requestedDuration === null ? availableDuration : Math.min(requestedDuration, availableDuration);
    if (duration <= 0) throw new Error('转写范围为空，请检查 startTime 和 duration');

    const cacheKey = buildAsrCacheKey({
      videoPath,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      model,
      language,
      startTime: requestedStart,
      duration
    });
    const cached = await readAsrCache(cacheKey, options.cacheDir);
    throwIfCanceled(options);
    if (cached) return cached;

    const chunks = planChunks(duration, chunkSeconds);
    if (!chunks.length) throw new Error('转写范围为空，请检查 startTime 和 duration');
    reportProgress(options, 'probe', {
      totalChunks: chunks.length,
      percent: 5,
      message: `检测到 ${formatDuration(probe.duration)} 视频，共 ${chunks.length} 个音频分片`
    });

    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'lep-asr-'));
    const allCues = [];
    const textParts = [];
    for (let index = 0; index < chunks.length; index += 1) {
      throwIfCanceled(options);
      const chunk = chunks[index];
      const outputPath = path.join(tempDir, `chunk-${index}.mp3`);
      const chunkBasePercent = 5 + (index / chunks.length) * 88;
      reportProgress(options, 'extract', {
        chunkIndex: index,
        totalChunks: chunks.length,
        percent: Math.round(chunkBasePercent),
        message: `正在提取第 ${index + 1}/${chunks.length} 段音频`
      });
      await extractAudioChunk(videoPath, outputPath, {
        start: requestedStart + chunk.start,
        duration: chunk.duration,
        signal: options.signal,
        isCanceled: options.isCanceled
      });
      throwIfCanceled(options);

      reportProgress(options, 'transcribe', {
        chunkIndex: index,
        totalChunks: chunks.length,
        percent: Math.round(chunkBasePercent + (88 / chunks.length) * 0.15),
        message: `正在转写第 ${index + 1}/${chunks.length} 段音频`
      });
      const transcribed = await transcribeAudioChunk(outputPath, {
        apiKey: options.apiKey,
        endpoint: options.endpoint,
        model,
        language,
        signal: options.signal,
        isCanceled: options.isCanceled
      });
      throwIfCanceled(options);
      allCues.push(...buildCuesFromDeltas(transcribed.deltas, {
        offsetSeconds: requestedStart + chunk.start,
        durationSeconds: chunk.duration
      }));
      if (transcribed.text) textParts.push(transcribed.text);
      reportProgress(options, 'transcribe', {
        chunkIndex: index,
        totalChunks: chunks.length,
        percent: Math.round(chunkBasePercent + (88 / chunks.length)),
        message: `已完成第 ${index + 1}/${chunks.length} 段音频`
      });
    }

    throwIfCanceled(options);
    reportProgress(options, 'merge', {
      chunkIndex: chunks.length - 1,
      totalChunks: chunks.length,
      percent: 95,
      message: '正在合并字幕并去重时间戳'
    });
    const cues = sortAndNormalizeCues(allCues, DEFAULT_MAX_CUE_DURATION);
    if (!cues.length) throw new Error('未识别到可用的字幕内容，请确认视频包含人声并重试');
    const result = {
      success: true,
      cues,
      text: textParts.join(' ').replace(/\s+/g, ' ').trim(),
      cached: false,
      model,
      chunks: chunks.length
    };
    await writeAsrCache(cacheKey, result, options.cacheDir);
    throwIfCanceled(options);
    return result;
  } catch (error) {
    if (isCanceled(options) || error instanceof AsrCanceledError) {
      return { success: false, canceled: true };
    }
    console.error('【ASR】视频转写失败:', error?.message || error);
    return { success: false, error: error?.message || '视频转写失败，请稍后重试' };
  } finally {
    if (tempDir) {
      try { await fs.promises.rm(tempDir, { recursive: true, force: true }); } catch (error) {
        console.warn('【ASR】清理临时目录失败:', error?.message || error);
      }
    }
  }
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  if (hours > 0) return `${hours}小时${minutes}分`;
  if (minutes > 0) return `${minutes}分${remainder}秒`;
  return `${remainder}秒`;
}

module.exports = {
  AsrCanceledError,
  createSseParser,
  collectAsrEvents,
  buildCuesFromDeltas,
  planChunks,
  deriveAsrEndpoint,
  buildAsrCacheKey,
  planAsrCachePrune,
  pruneAsrCache,
  ASR_CACHE_MAX_AGE_MS,
  ASR_CACHE_MAX_ENTRIES,
  ASR_CACHE_MAX_BYTES,
  transcribeVideo
};
