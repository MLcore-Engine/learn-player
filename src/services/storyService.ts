import { ipcClient } from './ipcClient';
import { resolveAiConfig } from './aiConfigService';
import type {
  StoryStyle,
  StoryDifficulty,
  StoryLength,
  StoryRow,
  SaveStoryPayload,
  GenerateTTSResult
} from '../types/story';
import { DEFAULT_CHAT_MODEL, DEFAULT_TTS_MODEL, DEFAULT_TTS_VOICE } from '../types/story';
import { withReasoningEffort } from './reasoning';
import { formatLocalDate, isValidDateKey } from '../utils/localDate';

/** Format persisted story time in the user's local calendar without inventing legacy dates. */
export const formatStoryCreatedDate = (createdAt: string | null | undefined): string => {
  const raw = createdAt?.trim();
  if (!raw) return '日期未知';
  // Date-only legacy values already represent a calendar day, not a UTC instant.
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return isValidDateKey(raw) ? raw : '日期未知';
  // SQLite CURRENT_TIMESTAMP is UTC but omits the timezone designator. JavaScript
  // otherwise parses "YYYY-MM-DD HH:mm:ss" as local time in some runtimes.
  const normalized = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw)
    ? `${raw.replace(' ', 'T')}Z`
    : raw;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? '日期未知' : formatLocalDate(date);
};

export interface GenerateStoryTextOptions {
  words: string[];
  style: StoryStyle;
  difficulty: StoryDifficulty;
  length: StoryLength;
  bilingual: boolean;
  model?: string;
  /** Progressive text callback (receives the accumulated raw string so far). */
  onProgress?: (accumulated: string) => void;
}

export interface GeneratedStoryText {
  title: string;
  bodyEn: string;
  bodyZh: string;
}

interface StreamEvent {
  requestId?: string;
  type?: 'delta' | 'complete' | 'error' | 'heartbeat';
  content?: string;
  message?: string;
}

const LENGTH_HINT: Record<StoryLength, string> = {
  short: 'about 120 English words',
  medium: 'about 250 English words',
  long: 'about 400 English words'
};

const STYLE_HINT: Record<StoryStyle, string> = {
  short_story: 'a short story with a clear, uplifting plot (positive, motivational, or slice-of-life)',
  dialogue: 'a two-person dialogue (label speakers as A: / B:)',
  scene: 'a vivid scene description with one or two characters'
};

const buildPrompt = (opts: GenerateStoryTextOptions): { system: string; user: string } => {
  const wordsLine = opts.words.map((w) => `"${w}"`).join(', ');
  const system = [
    'You are an English teacher writing engaging learning material for Chinese learners.',
    'Use the target words naturally — every target word MUST appear at least once.',
    'Keep grammar at the requested CEFR level.',
    'Tone: positive, uplifting, motivational, or warm slice-of-life. Avoid conflict, negativity, or dark themes.',
    'CRITICAL: Output a single valid JSON object and NOTHING else.',
    'No markdown fences, no prose before or after, no comments.',
    'The JSON MUST start with { and end with }.',
    'JSON shape: {"title": string, "body_en": string, "body_zh": string}.',
    opts.bilingual
      ? '"body_zh" must be a faithful Chinese translation of "body_en", paragraph-aligned.'
      : '"body_zh" can be an empty string.'
  ].join('\n');
  const user = [
    `Target words: ${wordsLine}.`,
    `Form: ${STYLE_HINT[opts.style]}.`,
    `CEFR level: ${opts.difficulty}.`,
    `Length: ${LENGTH_HINT[opts.length]}.`,
    'Wrap each target word in **double asterisks** in body_en the first time it appears.',
    'Return one JSON object, no other output.'
  ].join('\n');
  return { system, user };
};

const stripJsonFences = (s: string): string => {
  const trimmed = s.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1] : trimmed;
};

/** 提取完整 JSON 对象候选，允许模型在前后添加说明或代码围栏。 */
const extractJsonCandidates = (s: string): string[] => {
  const cleaned = stripJsonFences(s).replace(/^\uFEFF/, '').trim();
  const candidates: string[] = [cleaned];
  let searchFrom = 0;
  while (searchFrom < cleaned.length && candidates.length < 64) {
    const start = cleaned.indexOf('{', searchFrom);
    if (start < 0) break;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
      } else {
        if (ch === '"') inStr = true;
        else if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            candidates.push(cleaned.slice(start, i + 1));
            break;
          }
        }
      }
    }
    searchFrom = start + 1;
  }
  return candidates;
};

/** 修复尾逗号和字符串内裸换行； reasoning 字段不会被当作正文解析。 */
const repairJsonSyntax = (text: string): string => {
  let result = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) {
        result += ch;
        esc = false;
      } else if (ch === '\\') {
        result += ch;
        esc = true;
      } else if (ch === '"') {
        result += ch;
        inStr = false;
      } else if (ch === '\n') {
        result += '\\n';
      } else if (ch === '\r') {
        result += '\\r';
      } else if (ch === '\t') {
        result += '\\t';
      } else {
        result += ch;
      }
    } else if (ch === '"') {
      result += ch;
      inStr = true;
    } else if (ch === ',' && /^\s*[}\]]/.test(text.slice(i + 1))) {
      continue;
    } else {
      result += ch;
    }
  }
  return result;
};

const parseStoryJson = (text: string): { title?: string; body_en?: string; body_zh?: string } => {
  let lastError: unknown;
  for (const candidate of extractJsonCandidates(text)) {
    for (const variant of [candidate, repairJsonSyntax(candidate)]) {
      try {
        const parsed = JSON.parse(variant) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as { title?: string; body_en?: string; body_zh?: string };
        }
      } catch (error) {
        lastError = error;
      }
    }
  }
  throw new Error(`解析模型 JSON 失败: ${(lastError as Error)?.message || '未找到有效 JSON 对象'}`);
};

export const generateStoryText = async (opts: GenerateStoryTextOptions): Promise<GeneratedStoryText> => {
  if (!opts.words.length) throw new Error('请至少选择一个生词');
  const { apiUrl } = await resolveAiConfig({ requireApiKey: true });
  const { system, user } = buildPrompt(opts);
  const model = opts.model || DEFAULT_CHAT_MODEL;
  const requestData = withReasoningEffort(
    {
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ],
      temperature: 0.8,
      // Reasoning tokens share this budget with the final JSON. Measured need
      // for step-5 at effort=low is ~310 tokens; 4096 keeps a safe margin.
      max_tokens: 4096,
      stream: true
    },
    model,
    apiUrl
  );

  return new Promise<GeneratedStoryText>((resolve, reject) => {
    let accumulated = '';
    let deltaCount = 0;
    // 订阅必须在 performAIStream 之前注册，否则首批 delta 会在拿到 requestId
    // 之前就被主进程发出 → 渲染端还没监听 → 事件被丢弃。
    let knownRequestId: string | null = null;
    const buffered = new Map<string, StreamEvent[]>();
    let settled = false;
    let unsubscribe: (() => void) | null = null;

    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      if (unsubscribe) unsubscribe();
      fn();
    };

    const bufferEvent = (payload: StreamEvent): void => {
      if (!payload.requestId) return;
      let bucket = buffered.get(payload.requestId);
      if (!bucket) {
        if (buffered.size >= 16) {
          const oldestId = buffered.keys().next().value;
          if (oldestId) buffered.delete(oldestId);
        }
        bucket = [];
        buffered.set(payload.requestId, bucket);
      }
      if (payload.type === 'complete' || payload.type === 'error') {
        const terminal = bucket.findIndex(event => event.type === 'complete' || event.type === 'error');
        if (terminal >= 0) bucket.splice(terminal, 1);
      } else if (bucket.length >= 128) {
        return;
      }
      bucket.push(payload);
    };

    const handleEvent = (payload: StreamEvent): void => {
      if (payload.type === 'delta') {
        accumulated += payload.content || '';
        deltaCount++;
        opts.onProgress?.(accumulated);
      } else if (payload.type === 'complete') {
        finish(() => {
          if (!accumulated) {
            reject(new Error(`模型返回为空（deltas=${deltaCount}）。请检查主进程日志或在设置中更换在架模型后重试。`));
            return;
          }
          let parsed: { title?: string; body_en?: string; body_zh?: string };
          try {
            parsed = parseStoryJson(accumulated);
          } catch (e) {
            reject(new Error(`${(e as Error).message}. 原始: ${accumulated.slice(0, 200)}…`));
            return;
          }
          const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
          const bodyEn = typeof parsed.body_en === 'string' ? parsed.body_en : '';
          const bodyZh = typeof parsed.body_zh === 'string' ? parsed.body_zh : '';
          if (!bodyEn.trim()) {
            reject(new Error('模型未返回有效 body_en'));
            return;
          }
          resolve({ title, bodyEn, bodyZh });
        });
      } else if (payload.type === 'error') {
        finish(() => reject(new Error(payload.message || '流式错误')));
      }
    };

    unsubscribe = ipcClient.onAiStream((...args: unknown[]) => {
      const payload = args[0] as StreamEvent | undefined;
      if (!payload) return;
      if (knownRequestId === null) {
        if (payload.type === 'delta' || payload.type === 'complete' ||
            payload.type === 'error' || payload.type === 'heartbeat') {
          bufferEvent(payload);
        }
        return;
      }
      if (payload.requestId !== knownRequestId) return;
      handleEvent(payload);
    });

    (async () => {
      try {
        const result = await ipcClient.performAIStream(requestData, apiUrl);
        if (!result || result.success !== true) {
          throw new Error(result?.error || '主进程 AI 流式请求失败');
        }
        if (!result.requestId) throw new Error('主进程未返回 AI 流式请求 ID');
        knownRequestId = result.requestId;
        // 回放拿到 id 前缓存的事件，按 requestId 隔离并发故事生成。
        const earlyEvents = buffered.get(knownRequestId) || [];
        buffered.delete(knownRequestId);
        for (const ev of earlyEvents) {
          handleEvent(ev);
          if (settled) break;
        }
        buffered.clear();
      } catch (error) {
        finish(() => reject(error as Error));
      }
    })();
  });
};

export interface GenerateAudioOptions {
  text: string;
  voice?: string;
  model?: string;
  speed?: number;
  /** Only honored when model = stepaudio-2.5-tts. */
  instruction?: string;
}

export const generateAudio = async (opts: GenerateAudioOptions): Promise<GenerateTTSResult> => {
  await resolveAiConfig({ requireApiKey: true });
  return ipcClient.generateTTS({
    text: opts.text,
    voice: opts.voice || DEFAULT_TTS_VOICE,
    model: opts.model || DEFAULT_TTS_MODEL,
    speed: opts.speed ?? 1.0,
    instruction: opts.instruction,
    format: 'mp3'
  });
};

export const saveStory = async (payload: SaveStoryPayload): Promise<number> => {
  const r = await ipcClient.saveStory(payload);
  if (!r.success || r.id == null) throw new Error(r.error || '故事保存失败');
  return r.id;
};

export const updateStoryAudio = async (
  id: number,
  audioPath: string,
  audioSize: number,
  voice?: string,
  model?: string
): Promise<void> => {
  const r = await ipcClient.updateStoryAudio({ id, audioPath, audioSize, voice, model });
  if (r.error) throw new Error(r.error);
};

export const listStories = async (limit = 50): Promise<StoryRow[]> => {
  const r = await ipcClient.getStories({ limit });
  if (Array.isArray(r)) return r;
  throw new Error(r.error || '加载历史失败');
};

export const deleteStory = async (id: number): Promise<void> => {
  const r = await ipcClient.deleteStory({ id });
  if (r.error) throw new Error(r.error);
};

export const loadAudioDataUrl = async (filePath: string): Promise<string> => {
  const r = await ipcClient.readAudioFile(filePath);
  if (!r.success || !r.base64) throw new Error(r.error || '读取音频失败');
  return `data:audio/mpeg;base64,${r.base64}`;
};

export const downloadAudio = async (sourcePath: string, suggestedName: string): Promise<string | null> => {
  const r = await ipcClient.downloadStoryFile({
    sourcePath,
    suggestedName,
    mimeFilters: [{ name: 'Audio', extensions: ['mp3'] }]
  });
  if (r.canceled) return null;
  if (!r.success) throw new Error(r.error || '下载失败');
  return r.filePath || null;
};

export const downloadText = async (content: string, suggestedName: string): Promise<string | null> => {
  const r = await ipcClient.downloadStoryFile({
    content,
    suggestedName,
    mimeFilters: [{ name: 'Markdown', extensions: ['md'] }, { name: 'Text', extensions: ['txt'] }]
  });
  if (r.canceled) return null;
  if (!r.success) throw new Error(r.error || '下载失败');
  return r.filePath || null;
};
