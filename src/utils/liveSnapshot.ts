import { DEFAULT_LIVE_SETTINGS, EMPTY_LIVE_SHOWCASE, type LiveSettings, type LiveShowcase, type LiveSnapshot } from '../types/live';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Never expose a local file path or an arbitrary remote URL to the output window. */
export function safeLiveMediaUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname)) return null;
    if (url.pathname !== '/video' || url.searchParams.getAll('token').length !== 1) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Defensive removal of reasoning blocks if a provider includes them in content. */
export function stripLiveReasoning(value: string): string {
  return value
    .replace(/<(think|thinking|reasoning|analysis)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(think|thinking|reasoning|analysis)\b[^>]*>[\s\S]*$/gi, '')
    .replace(/【(?:思考|推理)】[\s\S]*?(?=【(?:回答|答案|解释)】|$)/g, '')
    .trim();
}

/** Keep accidental filesystem paths and provider error envelopes off the stage. */
export function maskLiveSensitiveText(value: string): string {
  return stripLiveReasoning(value)
    .replace(/file:\/\/\/[^\s<>"']+/gi, '[path hidden]')
    .replace(/(?:file:\/\/)?\/(?:Users|home|var|tmp|private|mnt|Volumes)\/[^\s<>"']+/gi, '[path hidden]')
    .replace(/\b(?:[A-Za-z]:[\\/]|\\\\)[^\s<>"']+/g, '[path hidden]')
    .replace(/\b(?:sk|rk)-[A-Za-z0-9_-]{12,}\b/g, '[key hidden]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi, '[key hidden]');
}

export function displayLiveText(value: string): string {
  return maskLiveSensitiveText(value).replace(/\[path hidden\]/g, '[路径已隐藏]').replace(/\[key hidden\]/g, '[密钥已隐藏]');
}

const finiteSeconds = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;

export interface LiveSnapshotInput {
  mediaUrl: unknown;
  position: unknown;
  duration: unknown;
  playing: boolean;
  rate: unknown;
  observedAt: number;
  seekRevision?: number;
  english: string;
  translation: string;
  selectedText: string;
  explanation: string;
  explaining: boolean;
  todaySeconds: number;
  totalSeconds: number;
  todayLearned: number | null;
  hidden: boolean;
  settings: LiveSettings;
  showcase?: LiveShowcase;
}

export function buildLiveSnapshot(input: LiveSnapshotInput): LiveSnapshot {
  const settings = { ...DEFAULT_LIVE_SETTINGS, ...input.settings };
  const concealed = input.hidden || settings.privacy;
  const showStats = settings.showStats && !concealed;
  return {
    mediaUrl: concealed ? null : safeLiveMediaUrl(input.mediaUrl),
    position: finiteSeconds(input.position),
    duration: finiteSeconds(input.duration),
    playing: concealed ? false : input.playing,
    rate: finiteSeconds(input.rate) || 1,
    observedAt: input.observedAt,
    ...(input.seekRevision !== undefined ? { seekRevision: input.seekRevision } : {}),
    english: concealed ? '' : input.english,
    translation: concealed || !settings.showTranslation ? '' : input.translation,
    selectedText: concealed ? '' : maskLiveSensitiveText(input.selectedText),
    explanation: concealed ? '' : maskLiveSensitiveText(input.explanation),
    explaining: !concealed && input.explaining,
    todaySeconds: showStats ? finiteSeconds(input.todaySeconds) : 0,
    totalSeconds: showStats ? finiteSeconds(input.totalSeconds) : 0,
    todayLearned: showStats ? input.todayLearned : null,
    hidden: concealed,
    settings,
    ...(input.showcase ? { showcase: concealed ? { ...EMPTY_LIVE_SHOWCASE, feature: input.showcase.feature } : {
      ...input.showcase,
      transcript: input.showcase.transcript.map(item => ({ ...item, text: maskLiveSensitiveText(item.text) })),
      review: showStats ? input.showcase.review : null,
      records: showStats ? input.showcase.records : [],
      plan: showStats ? input.showcase.plan : null,
      reviewCard: showStats ? input.showcase.reviewCard : null,
      story: showStats && input.showcase.story ? { ...input.showcase.story, translation: settings.showTranslation ? input.showcase.story.translation : '' } : null
    } } : {})
  };
}

/** Transport clocks are not rendered by either audience stage. Keeping them
 * out of the presentation key prevents 4 Hz heartbeats from repainting cards,
 * relayouting captions and re-rendering the host sidebar on every sample. */
export function livePresentationKey(snapshot: LiveSnapshot | null): string {
  if (!snapshot) return '';
  const { position, duration, rate, observedAt, seekRevision, playing, ...presentation } = snapshot;
  return JSON.stringify(presentation);
}
