import type { LiveFeature, LiveSnapshot } from '../../types/live';
import { displayLiveText } from '../../utils/liveSnapshot';

export type LiveCameraLayout = 'off' | 'reserve' | 'pip';
export type LiveReviewRating = 'again' | 'hard' | 'good' | 'easy';

export interface ProductCtaConfig {
  brand?: string;
  websiteLabel?: string;
  websiteUrl?: string;
  installLabel?: string;
  installUrl?: string;
  qrImageSrc?: string;
  qrAlt?: string;
  qrHint?: string;
}

export interface ResolvedProductCta {
  brand: string;
  websiteLabel: string;
  websiteUrl: string;
  installLabel: string;
  installUrl: string;
  qrImageSrc?: string;
  qrAlt: string;
  qrHint?: string;
}

export interface ProductLiveStageConfig {
  cta?: ProductCtaConfig;
  camera?: {
    layout?: LiveCameraLayout;
    label?: string;
    ariaLabel?: string;
  };
  sentence?: {
    loopCount?: number;
    activeLoop?: number;
    rate?: number;
  };
  review?: {
    rating?: LiveReviewRating;
    nextReviewLabel?: string;
  };
  tourIntervalMs?: number;
}

export const PRODUCT_FEATURE_LABELS: Record<LiveFeature, string> = {
  overview: '产品功能',
  explain: 'AI 即时讲解',
  transcript: '双语文稿',
  sentence: '单句精听',
  review: '间隔复习',
  stats: '学习统计',
  plan: '学习计划',
  summary: '学习总结与故事',
};

export const LEP_PRODUCT_URLS = {
  github: 'https://github.com/MLcore-Engine/learn-player',
  releases: 'https://github.com/MLcore-Engine/learn-player/releases/latest',
} as const;

export const DEFAULT_PRODUCT_CTA: ResolvedProductCta = {
  brand: '体验 LEP',
  websiteLabel: 'GitHub · MLcore-Engine/learn-player',
  websiteUrl: LEP_PRODUCT_URLS.github,
  installLabel: '下载安装 · Releases',
  installUrl: LEP_PRODUCT_URLS.releases,
  qrAlt: '产品二维码区域',
  qrHint: '可配置真实二维码',
};

export function resolveProductCta(config?: ProductCtaConfig): ResolvedProductCta {
  const websiteUrl = config?.websiteUrl?.trim() || DEFAULT_PRODUCT_CTA.websiteUrl;
  const installUrl = config?.installUrl?.trim() || DEFAULT_PRODUCT_CTA.installUrl;
  const customWebsite = Boolean(config?.websiteUrl?.trim());
  const customInstall = Boolean(config?.installUrl?.trim());
  return {
    brand: config?.brand?.trim() || DEFAULT_PRODUCT_CTA.brand,
    websiteLabel: config?.websiteLabel?.trim() || (customWebsite ? '产品官网' : DEFAULT_PRODUCT_CTA.websiteLabel),
    websiteUrl,
    installLabel: config?.installLabel?.trim() || (customInstall ? '安装入口' : DEFAULT_PRODUCT_CTA.installLabel),
    installUrl,
    qrImageSrc: config?.qrImageSrc?.trim() || undefined,
    qrAlt: config?.qrAlt?.trim() || DEFAULT_PRODUCT_CTA.qrAlt,
    qrHint: config?.qrHint?.trim() || (config?.qrImageSrc?.trim() ? undefined : DEFAULT_PRODUCT_CTA.qrHint),
  };
}

export function resolveCameraLayout(
  reserveCamera: boolean,
  configured?: LiveCameraLayout,
  persisted?: LiveCameraLayout
): LiveCameraLayout {
  if (configured) return configured;
  if (persisted === 'reserve' || persisted === 'pip') return persisted;
  return reserveCamera ? 'reserve' : 'off';
}

export function formatPlaybackRate(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '1×';
  return `${Number(value.toFixed(2))}×`;
}

function positiveInteger(value: number | undefined): number | undefined {
  if (!Number.isFinite(value) || value === undefined || value < 1) return undefined;
  return Math.floor(value);
}

export interface SentencePlaybackState {
  progress: number;
  percent: number;
  rate: number;
  rateLabel: string;
  loopLabel: string;
  phase: string;
}

/** Derive playback state only from the public snapshot and optional presenter configuration. */
export function deriveSentencePlayback(
  snapshot: LiveSnapshot,
  options: NonNullable<ProductLiveStageConfig['sentence']> = {}
): SentencePlaybackState {
  const sentence = snapshot.showcase?.sentence;
  const rate = Number.isFinite(options.rate) && (options.rate ?? 0) > 0
    ? options.rate as number
    : Number.isFinite(snapshot.rate) && snapshot.rate > 0 ? snapshot.rate : 1;
  const loopsDone = positiveInteger(sentence?.loopsDone);
  const loopCount = positiveInteger(options.loopCount) ?? positiveInteger(sentence?.loopCount);
  const activeLoop = positiveInteger(options.activeLoop)
    ?? (sentence?.loopMode === 'sentence' && loopsDone !== undefined ? loopsDone + 1 : undefined);
  let loopLabel = '循环精听';
  if (activeLoop && loopCount) loopLabel = `第 ${Math.min(activeLoop, loopCount)} / ${loopCount} 轮`;
  else if (loopCount) loopLabel = `共 ${loopCount} 轮循环`;
  else if (activeLoop) loopLabel = `第 ${activeLoop} 轮`;
  else if (sentence?.loopMode === 'sentence') loopLabel = '单句循环中';
  else if (sentence?.loopMode === 'ab') loopLabel = 'A/B 循环精听';

  const span = sentence ? sentence.end - sentence.start : 0;
  const progress = sentence && span > 0
    ? Math.min(1, Math.max(0, (snapshot.position - sentence.start) / span))
    : 0;
  const percent = Math.round(progress * 100);
  let phase = '等待提取';
  if (sentence) {
    if (!snapshot.playing) phase = progress >= 1 ? '本遍已播放' : progress > 0 ? '已暂停' : '待播放';
    else if (progress >= 1) phase = '本遍完成';
    else if (progress > 0) phase = sentence.loopMode === 'sentence' ? '单句循环中' : '循环播放中';
    else phase = '等待进入片段';
  }

  return { progress, percent, rate, rateLabel: formatPlaybackRate(rate), loopLabel, phase };
}

function cleanMarkdownText(value: string): string {
  return value
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/_([^_\n]+)_/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

type ExplanationKey = 'word' | 'meaning' | 'example' | 'context';

function classifyExplanationLabel(label: string): ExplanationKey | null {
  const normalized = cleanMarkdownText(label)
    .replace(/^[【[(（]+|[】\])）]+$/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
  if (/^(单词|词汇|短语|word|phrase|句子|sentence)$/.test(normalized)) return 'word';
  if (/^(释义|词义|含义|意思|解释|翻译|中文翻译|中文释义|meaning|definition|translation|sense)$/.test(normalized)) return 'meaning';
  if (/^(例句|示例|例子|example|examples)$/.test(normalized)) return 'example';
  if (/^(语境|上下文|用法|搭配|背景|背景知识|文化背景|语法|语法解析|同义词|重点词汇|context|usage|grammar|background|synonyms?|synonym)$/.test(normalized)) return 'context';
  return null;
}

export interface ParsedExplanationSections {
  word: string;
  meaning: string;
  example: string;
  context: string;
  raw: string;
  hasStructuredSections: boolean;
}

/**
 * Split real AI output into word, meaning, example and context without inventing content.
 * Recognized labels and the app's word/sentence prompt formats are classified; anything
 * ambiguous remains in context (or meaning when no labels exist) so text is never dropped.
 */
export function parseExplanationSections(explanation: string, selectedText: string): ParsedExplanationSections {
  const raw = displayLiveText(explanation).replace(/\r\n?/g, '\n').trim();
  const word = displayLiveText(selectedText).replace(/\s+/g, ' ').trim();
  const sections: Record<ExplanationKey, string[]> = { word: [], meaning: [], example: [], context: [] };
  const unclassified: string[] = [];
  let current: ExplanationKey | null = null;
  let sawExplicitLabel = false;
  if (!raw) return { word, meaning: '', example: '', context: '', raw: '', hasStructuredSections: false };

  const normalized = raw
    .replace(/【([^】\n]{1,16})】\s*[:：]?/g, '$1：')
    .replace(/([。；;])\s*(?=(?:单词|释义|词义|例句|语境|用法|中文翻译|语法解析|背景知识)\s*[:：])/g, '$1\n')
    .replace(/\s*\|\s*(?=(?:单词|释义|词义|例句|语境|用法|中文翻译|语法解析|背景知识)\s*[:：])/g, '\n');

  for (const sourceLine of normalized.split('\n')) {
    const trimmed = sourceLine.trim();
    if (!trimmed || /^[-*_]{3,}$/.test(trimmed)) {
      if (current && sections[current].length) sections[current].push('');
      continue;
    }
    const withoutHeading = trimmed.replace(/^#{1,6}\s*/, '');
    const withoutMarker = withoutHeading.replace(/^(?:[-*+•]\s+|\d+[.)、]\s*)/, '');

    const labelMatch = /^(?:\*\*|__)?\s*([^:：*\n]{1,28}?)\s*(?:\*\*|__)?\s*[:：]\s*(.*)$/.exec(withoutMarker);
    if (labelMatch) {
      const key = classifyExplanationLabel(labelMatch[1]);
      if (key) {
        sawExplicitLabel = true;
        current = key;
        const rest = cleanMarkdownText(labelMatch[2]);
        if (rest) {
          if (key === 'word') {
            if (!word && !sections.word.length) sections.word.push(rest);
            else if (rest.replace(/\s+/g, ' ').toLowerCase() !== word.toLowerCase()) {
              sections.meaning.push(rest);
              current = 'meaning';
            }
          } else {
            sections[key].push(rest);
          }
        }
        continue;
      }
    }

    const leadingBold = /^(?:\*\*|__)([^*_]{1,80})(?:\*\*|__)\s*(.*)$/.exec(withoutMarker);
    if (leadingBold) {
      const candidate = cleanMarkdownText(leadingBold[1]);
      const maybeLabel = classifyExplanationLabel(candidate);
      const rest = cleanMarkdownText(leadingBold[2]);
      if (maybeLabel && /^(中文翻译|翻译|释义|词义|含义|意思|例句|示例|语境|上下文|背景知识|语法解析|同义词|重点词汇)$/.test(candidate.replace(/\s+/g, ''))) {
        sawExplicitLabel = true;
        current = maybeLabel;
        if (rest) sections[current].push(rest);
        continue;
      }
      if (candidate && (!word || candidate.toLowerCase() === word.toLowerCase())) {
        if (!word && !sections.word.length) sections.word.push(candidate);
        current = 'meaning';
        if (rest) sections.meaning.push(rest);
        continue;
      }
    }

    const text = cleanMarkdownText(withoutMarker);
    if (!text) continue;
    if (current) sections[current].push(text);
    else unclassified.push(text);
  }

  if (unclassified.length) {
    if (!sections.meaning.length && !sections.example.length && !sections.context.length) sections.meaning.push(...unclassified);
    else sections.context.push(...unclassified);
  }

  const join = (items: string[]): string => items.join('\n').replace(/[；;]\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  const result = {
    word: sections.word.join(' ').trim() || word,
    meaning: join(sections.meaning),
    example: join(sections.example),
    context: join(sections.context),
    raw,
    hasStructuredSections: sawExplicitLabel || sections.example.length > 0,
  };
  if (!result.meaning && !result.example && !result.context) result.meaning = raw;
  return result;
}

/** Split a real study-plan goal into concrete tasks without generating new tasks. */
export function splitPlanTasks(goal: string): string[] {
  const clean = displayLiveText(goal).trim();
  if (!clean) return [];
  return clean
    .split(/\r?\n|[;；]|(?=\s*(?:\d+[.)、]|[-*•])\s+)/)
    .map(item => item.replace(/^\s*(?:\d+[.)、]|[-*•])\s*/, '').trim())
    .filter(Boolean);
}
