import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { LiveFeature, LiveShowcase, LiveSnapshot } from '../../types/live';
import { displayLiveText } from '../../utils/liveSnapshot';
import { splitBilingualCue } from '../../utils/liveSubtitles';
import releaseQrImage from '../../assets/lep-releases-qr.png';
import {
  PRODUCT_FEATURE_LABELS,
  deriveSentencePlayback,
  parseExplanationSections,
  resolveCameraLayout,
  resolveProductCta,
  splitPlanTasks,
  type LiveCameraLayout,
  type ProductLiveStageConfig,
  type ResolvedProductCta
} from './liveProductPresentation';
import './ProductLiveStage.css';

const TOUR = [
  {
    id: 'explain',
    title: '点击字幕，AI 即时讲解',
    detail: '点击英文单词或选中句子，查看释义、例句和语境分析。',
    steps: ['点击字幕中的单词或句子', '查看单词、释义、例句与语境', '继续播放，不打断学习节奏']
  },
  {
    id: 'transcript',
    title: '视频与双语字幕同步',
    detail: '浏览完整双语文稿，点击字幕直接跳转到对应的原声。',
    steps: ['跟随当前字幕自动定位', '英文与译文分层阅读', '点击任意一句回到对应原声']
  },
  {
    id: 'sentence',
    title: '一键提取单句原声',
    detail: '将难懂的一句话固定下来，循环精听、倍速播放、盲听与听写。',
    steps: ['提取当前句的原声片段', '设置循环次数与播放倍速', '切换盲听或听写进行巩固']
  },
  {
    id: 'review',
    title: '查过的词句自动沉淀',
    detail: 'AI 解释自动入库，使用间隔复习和翻卡练习巩固记忆。',
    steps: ['先看问题主动回忆', '翻卡查看真实释义', '评分后安排下次复习']
  },
  {
    id: 'stats',
    title: '学习记录自动统计',
    detail: '查看每天的观看时长、查询与复习记录，了解自己的进度。',
    steps: ['今日学习时长与词句数', '累计学习小时目标', '连续学习与复习节奏']
  },
  {
    id: 'plan',
    title: '生成专属学习计划',
    detail: '根据目标和学习记录制定每日计划，跟踪完成情况。',
    steps: ['拆解具体学习任务', '展示计划打卡进度', '用今日记录确认完成情况']
  },
  {
    id: 'summary',
    title: '用生词生成练习故事',
    detail: '把学过的词汇组织成双语故事，结合 AI 配音进行跟读与复习。',
    steps: ['汇总今日学过的词句', '生成双语练习故事', '盲听、跟读与复习']
  }
] as const;

type TourFeature = typeof TOUR[number]['id'];
type SpecificFeature = Exclude<LiveFeature, 'overview'>;

/** Display an explicit excerpt of real data, without inventing a summary or changing its meaning. */
export function productExcerpt(value: string, limit: number): string {
  const clean = displayLiveText(value)
    .replace(/(^|\n)\s*#{1,6}\s+/g, '$1')
    .replace(/\*\*|__|\u0060/g, '')
    .replace(/\s+/g, ' ').trim();
  const chars = Array.from(clean);
  if (chars.length <= limit) return clean;
  return chars.slice(0, limit - 1).join('').trimEnd() + '…';
}

const timeLabel = (seconds: number): string => {
  const n = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
};

function HighlightedCaption({ text, selection }: { text: string; selection: string }) {
  const word = displayLiveText(selection).trim();
  if (!word) return <>{text}</>;
  const index = text.toLocaleLowerCase().indexOf(word.toLocaleLowerCase());
  if (index < 0) return <>{text}</>;
  const end = index + word.length;
  // Only highlight a full selected word/phrase, not a coincidental word fragment.
  if ((/[a-z0-9]/i.test(word[0]) && /[a-z0-9]/i.test(text[index - 1] || '')) ||
      (/[a-z0-9]/i.test(word[word.length - 1]) && /[a-z0-9]/i.test(text[end] || ''))) return <>{text}</>;
  return <>{text.slice(0, index)}<mark>{text.slice(index, end)}</mark>{text.slice(end)}</>;
}

function Metric({ value, label }: { value: number | string; label: string }) {
  return <div className="product-stage__metric"><strong>{value}</strong><span>{label}</span></div>;
}

function Capability({ feature }: { feature: typeof TOUR[number] }) {
  return <>
    <h2 className="product-stage__heading">{feature.title}</h2>
    <p className="product-stage__detail">{feature.detail}</p>
    <ol className="product-stage__steps" aria-label="功能操作过程">
      {feature.steps.map((step, index) => <li key={step}><span>{index + 1}</span>{step}</li>)}
    </ol>
  </>;
}

const EXPLANATION_FIELDS: Array<{ key: 'word' | 'meaning' | 'example' | 'context'; label: string; empty: string }> = [
  { key: 'word', label: '单词 / 短语', empty: '等待选中文本' },
  { key: 'meaning', label: '释义', empty: '当前讲解未单独提供释义' },
  { key: 'example', label: '例句', empty: '当前讲解未单独提供例句' },
  { key: 'context', label: '语境', empty: '当前讲解未单独提供语境' }
];

function ExplanationView({ snapshot }: { snapshot: LiveSnapshot }) {
  const generating = snapshot.explaining;
  // The shared AI flow keeps the previous explanation until the next request
  // completes. Never pair that stale answer with a newly selected word/sentence.
  const visibleExplanation = generating ? '' : snapshot.explanation;
  const parsed = useMemo(
    () => parseExplanationSections(visibleExplanation, snapshot.selectedText),
    [visibleExplanation, snapshot.selectedText]
  );
  return <div className="product-stage__explain" data-structured={parsed.hasStructuredSections ? 'true' : 'false'}>
    {EXPLANATION_FIELDS.map(field => {
      const value = parsed[field.key];
      const empty = generating && field.key === 'meaning' ? 'AI 正在生成讲解…' : field.empty;
      return <article className={`product-stage__explain-card product-stage__explain-card--${field.key}`} data-section={field.key} key={field.key}>
        <span className="product-stage__explain-label">{field.label}</span>
        {value
          ? <p className="product-stage__explain-text" lang={field.key === 'word' || field.key === 'example' ? 'en' : undefined}>{value}</p>
          : <p className="product-stage__explain-empty">{empty}</p>}
      </article>;
    })}
  </div>;
}

function TranscriptView({ snapshot, cues }: { snapshot: LiveSnapshot; cues: LiveShowcase['transcript'] }) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const activeIndex = cues.findIndex(cue => cue.current);
  const activeKey = activeIndex >= 0 ? `${activeIndex}-${cues[activeIndex].time}` : '';

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('[data-current="true"]');
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'center', behavior: 'auto' });
    }
  }, [activeKey, cues.length]);

  return <div
    className="product-stage__transcript"
    ref={listRef}
    role="region"
    aria-label="双语文稿，随播放自动滚动"
    tabIndex={0}
    data-scrollable="true"
  >
    {cues.map((cue, index) => {
      const split = splitBilingualCue({ start: cue.time, end: cue.time + 1, text: cue.text });
      const raw = displayLiveText(cue.text).trim();
      let english = split.english;
      let translation = split.translation;
      // Recover an inline bilingual line such as "Keep learning. 继续学习。" without
      // modifying the shared subtitle parser outside this component boundary.
      if (!english && translation) {
        const firstCjk = translation.search(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u);
        if (firstCjk > 0 && /[A-Za-z]/.test(translation.slice(0, firstCjk))) {
          english = translation.slice(0, firstCjk).trim();
          translation = translation.slice(firstCjk).trim();
        }
      }
      if (!english && !translation) english = raw;
      const visibleTranslation = snapshot.settings.showTranslation ? translation : '';
      return <div
        className="product-stage__cue"
        data-current={cue.current ? 'true' : 'false'}
        aria-current={cue.current ? 'true' : undefined}
        key={`${cue.time}-${index}`}
      >
        <span>{timeLabel(cue.time)}{cue.current ? ' · 当前字幕' : ''}</span>
        {english && <p lang="en">{english}</p>}
        {visibleTranslation && <p className="product-stage__cue-translation" lang="zh-CN">{visibleTranslation}</p>}
      </div>;
    })}
  </div>;
}

function SentenceView({ snapshot, config }: { snapshot: LiveSnapshot; config?: ProductLiveStageConfig }) {
  const sentence = snapshot.showcase?.sentence;
  if (!sentence) return <><h2 className="product-stage__heading">单句原声精听</h2><p className="product-stage__detail">等待主播提取当前句原声</p></>;
  const playback = deriveSentencePlayback(snapshot, config?.sentence);
  return <>
    <div className="product-stage__section-head">
      <h2 className="product-stage__heading">单句原声精听</h2>
      <span className="product-stage__badge" data-saved={sentence.saved}>{sentence.saved ? '已收藏' : '已提取'}</span>
    </div>
    <p className="product-stage__detail product-stage__quote" lang="en">{displayLiveText(sentence.text)}</p>
    <p className="product-stage__note">{timeLabel(sentence.start)} – {timeLabel(sentence.end)} · {sentence.saved ? '已收藏单句原声' : '已提取原声片段'}</p>
    <div className="product-stage__playback-chips" aria-label="单句播放状态">
      <span>{playback.loopLabel}</span>
      <span>倍速 {playback.rateLabel}</span>
      <span>{playback.phase}</span>
    </div>
    <div className="product-stage__progress" role="progressbar" aria-label="单句循环进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={playback.percent}>
      <span style={{ width: `${playback.percent}%` }} />
    </div>
    <p className="product-stage__note">当前进度 {playback.percent}% · {timeLabel(Math.max(sentence.start, snapshot.position))} / {timeLabel(sentence.end)}</p>
  </>;
}

const REVIEW_RATINGS = [
  { id: 'again', label: '忘记' },
  { id: 'hard', label: '模糊' },
  { id: 'good', label: '记得' },
  { id: 'easy', label: '熟练' }
] as const;

function ReviewView({ snapshot, config }: { snapshot: LiveSnapshot; config?: ProductLiveStageConfig }) {
  if (!snapshot.settings.showStats) return <p className="product-stage__note">个人学习记录已隐藏</p>;
  const data = snapshot.showcase;
  const card = data?.reviewCard;
  const review = data?.review;
  if (!card && !review) return <><h2 className="product-stage__heading">生词间隔复习</h2><p className="product-stage__note">等待加载复习记录</p></>;
  return <>
    <h2 className="product-stage__heading">生词间隔复习</h2>
    {card && <div className="product-stage__review-card" data-revealed={card.revealed ? 'true' : 'false'}>
      <div className="product-stage__review-card-head">
        <span>间隔复习 · 翻卡</span>
        <strong>{card.revealed ? '答案已翻开' : '待翻卡'}</strong>
      </div>
      <p className="product-stage__review-question">{displayLiveText(card.question)}</p>
      {card.revealed
        ? <p className="product-stage__review-answer">{displayLiveText(card.answer) || '答案已翻开'}</p>
        : <p className="product-stage__review-hint">翻卡后显示答案，再选择记忆评分。</p>}
    </div>}
    <div className="product-stage__rating" role="group" aria-label="复习评分">
      {REVIEW_RATINGS.map((rating, index) => <span key={rating.id} data-selected={config?.review?.rating === rating.id}>
        {card?.ratingLabels?.[index] || rating.label}
      </span>)}
    </div>
    <p className="product-stage__note">下次复习：{config?.review?.nextReviewLabel || (card?.nextReview ? displayLiveText(card.nextReview) : '评分后按掌握程度自动安排')}</p>
    {review && <div className="product-stage__metrics">
      <Metric value={review.due} label="待复习" /><Metric value={review.mastered} label="已掌握" /><Metric value={review.total} label="词句总数" />
    </div>}
    {review && <p className="product-stage__note">今日复习 {review.today} 条 · 连续学习 {review.streak} 天</p>}
  </>;
}

function PlanView({ snapshot }: { snapshot: LiveSnapshot }) {
  if (!snapshot.settings.showStats) return <p className="product-stage__note">个人学习记录已隐藏</p>;
  const plan = snapshot.showcase?.plan;
  if (!plan) return <><h2 className="product-stage__heading">个性化学习计划</h2><p className="product-stage__note">等待主播制定计划</p></>;
  const dailyTasks = (plan.dailyFocus ?? []).map(item => displayLiveText(item)).filter(Boolean);
  const tasks = dailyTasks.length ? dailyTasks : splitPlanTasks(plan.goal);
  const progress = Math.max(0, Math.min(100, Math.round(plan.progress)));
  const records = snapshot.showcase?.records ?? [];
  const completedDays = plan.completedDates?.length ?? 0;
  return <>
    <div className="product-stage__section-head">
      <h2 className="product-stage__heading">个性化学习计划</h2>
      <span className="product-stage__badge">{plan.days} 天计划 · {plan.todayChecked ? '今日已打卡' : '今日待打卡'}</span>
    </div>
    <div className="product-stage__progress" role="progressbar" aria-label="学习计划打卡进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
      <span style={{ width: `${progress}%` }} />
    </div>
    <p className="product-stage__note">计划打卡进度 {progress}% · 已打卡 {completedDays} / {plan.days} 天</p>
    <div className="product-stage__task-list" aria-label="学习计划任务">
      {(tasks.length ? tasks : ['当前学习计划']).map((task, index) => <div className="product-stage__task" key={`${task}-${index}`}>
        <span className="product-stage__task-check" aria-hidden="true">{plan.todayChecked ? '✓' : '□'}</span><span>{task}</span>
      </div>)}
    </div>
    {!!plan.recommendations?.length && <div className="product-stage__checkin" aria-label="学习计划建议">
      <div className="product-stage__section-head"><strong>专项建议</strong><span>{plan.recommendations.length} 条</span></div>
      {plan.recommendations.map((item, index) => <p key={`${item}-${index}`}><span aria-hidden="true">→</span>{displayLiveText(item)}</p>)}
    </div>}
    <div className="product-stage__checkin" aria-label="今日打卡记录">
      <div className="product-stage__section-head"><strong>今日打卡</strong><span>{records.length} 项</span></div>
      {records.length
        ? records.map((record, index) => <p key={`${record}-${index}`}><span aria-hidden="true">✓</span>{displayLiveText(record)}</p>)
        : <p className="product-stage__note">今日暂无学习记录，完成学习后会显示在这里。</p>}
    </div>
  </>;
}

function SummaryView({ snapshot }: { snapshot: LiveSnapshot }) {
  if (!snapshot.settings.showStats) return <p className="product-stage__note">个人学习记录已隐藏</p>;
  const data = snapshot.showcase;
  const story = data?.story;
  const records = data?.records ?? [];
  if (!story && !records.length) return <><h2 className="product-stage__heading">学习内容一键汇总</h2><p className="product-stage__note">暂无今日学习记录或练习故事</p></>;
  return <>
    <h2 className="product-stage__heading">{story ? (story.blind ? 'AI 故事盲听' : displayLiveText(story.title) || 'AI 双语故事') : '学习内容一键汇总'}</h2>
    {story && <div className="product-stage__story" data-blind={story.blind ? 'true' : 'false'}>
      {story.blind
        ? <p className="product-stage__detail">盲听模式中，故事内容已隐藏。</p>
        : <>
            <p className="product-stage__detail" lang="en">{displayLiveText(story.english)}</p>
            {snapshot.settings.showTranslation && story.translation && <p className="product-stage__note" lang="zh-CN">{displayLiveText(story.translation)}</p>}
          </>}
    </div>}
    {records.length > 0 && <div className="product-stage__records">
      <span className="product-stage__explain-label">今日学习记录</span>
      {records.map((record, index) => <p key={`${record}-${index}`}>{displayLiveText(record)}</p>)}
    </div>}
  </>;
}

function ActualFeature({
  snapshot,
  feature,
  mode,
  config
}: {
  snapshot: LiveSnapshot;
  feature: SpecificFeature;
  mode: 'tour' | 'manual';
  config?: ProductLiveStageConfig;
}) {
  const data = snapshot.showcase;
  const capability = TOUR.find(item => item.id === feature) ?? TOUR[0];
  const fallback = <Capability feature={capability} />;
  switch (feature) {
    case 'explain': {
      const hasContent = Boolean(snapshot.selectedText.trim() || snapshot.explanation.trim() || snapshot.explaining);
      if (!hasContent) return mode === 'tour' ? fallback : <><h2 className="product-stage__heading">AI 即时讲解</h2><p className="product-stage__detail">点击字幕中的单词或选中句子，开始查看讲解。</p></>;
      return <ExplanationView snapshot={snapshot} />;
    }
    case 'transcript': {
      const cues = data?.transcript ?? [];
      if (!cues.length) return mode === 'tour' ? fallback : <><h2 className="product-stage__heading">双语文稿</h2><p className="product-stage__note">等待加载字幕文稿</p></>;
      return <TranscriptView snapshot={snapshot} cues={cues} />;
    }
    case 'sentence': {
      if (!data?.sentence) return mode === 'tour' ? fallback : <SentenceView snapshot={snapshot} config={config} />;
      return <SentenceView snapshot={snapshot} config={config} />;
    }
    case 'review': {
      if (!snapshot.settings.showStats) return <p className="product-stage__note">个人学习记录已隐藏</p>;
      if (!data?.reviewCard && !data?.review) return mode === 'tour' ? fallback : <ReviewView snapshot={snapshot} config={config} />;
      return <ReviewView snapshot={snapshot} config={config} />;
    }
    case 'stats':
      return snapshot.settings.showStats ? <>
        <h2 className="product-stage__heading">学习数据自动记录</h2>
        <div className="product-stage__metrics">
          <Metric value={Math.floor(snapshot.todaySeconds / 60)} label="今日分钟" />
          <Metric value={snapshot.todayLearned ?? '—'} label="今日词句" />
          <Metric value={(snapshot.totalSeconds / 3600).toFixed(1)} label="累计小时" />
        </div>
        <p className="product-stage__note">实际学习记录{data?.review ? ` · 连续学习 ${data.review.streak} 天` : ''}</p>
      </> : <p className="product-stage__note">个人学习记录已隐藏</p>;
    case 'plan': {
      if (!snapshot.settings.showStats) return <p className="product-stage__note">个人学习记录已隐藏</p>;
      if (!data?.plan) return mode === 'tour' ? fallback : <PlanView snapshot={snapshot} />;
      return <PlanView snapshot={snapshot} />;
    }
    case 'summary': {
      if (!snapshot.settings.showStats) return <p className="product-stage__note">个人学习记录已隐藏</p>;
      if (!data?.story && !data?.records.length) return mode === 'tour' ? fallback : <SummaryView snapshot={snapshot} />;
      return <SummaryView snapshot={snapshot} />;
    }
    default:
      return fallback;
  }
}

function CameraSlot({ layout, config }: { layout: LiveCameraLayout; config?: ProductLiveStageConfig }) {
  if (layout === 'off') return null;
  const label = config?.camera?.label?.trim() || '主播人像预留';
  const ariaLabel = config?.camera?.ariaLabel?.trim() || '主播摄像头预留区域';
  return <div className="product-stage__camera" data-layout={layout} role="img" aria-label={ariaLabel}>
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="3" y="6" width="12" height="12" rx="3" />
      <path d="m15 10 5-3v10l-5-3z" />
    </svg>
    <span>{label}</span>
    <small>不访问摄像头</small>
  </div>;
}

function QrSlot({ cta }: { cta: ResolvedProductCta }) {
  if (cta.qrImageSrc) {
    return <div className="product-stage__qr"><img src={cta.qrImageSrc} alt={cta.qrAlt} /></div>;
  }
  return <div className="product-stage__qr product-stage__qr--placeholder" role="img" aria-label={`${cta.qrAlt}，${cta.qrHint || '可配置真实二维码'}`}>
    <svg viewBox="0 0 21 21" aria-hidden="true" focusable="false">
      <path d="M1 1h7v7H1zm2 2v3h3V3zM13 1h7v7h-7zm2 2v3h3V3zM1 13h7v7H1zm2 2v3h3v-3z" />
      <path d="M10 2h1v2h-1zm0 4h2v1h-2zM9 8h2v2H9zm4 0h2v1h-2zm3 0h3v1h-3zM2 10h3v1H2zm5 0h1v3H7zm3 3h2v1h-2zm3 0h2v2h-2zm4 0h3v1h-3zm-8 3h2v1h-2zm4 0h2v3h-2zm3 1h2v2h-2z" />
    </svg>
    <span>{cta.qrHint || '二维码区域'}</span>
  </div>;
}

export interface ProductLiveStageProps {
  snapshot: LiveSnapshot;
  video: React.ReactNode;
  config?: ProductLiveStageConfig;
}

export default function ProductLiveStage({ snapshot, video, config }: ProductLiveStageProps) {
  const hidden = snapshot.hidden || snapshot.settings.privacy;
  // An explicit host selection always wins. AI generation may only become the
  // default when the snapshot has no explicit feature at all; overview stays auto.
  const explicitFeature = snapshot.showcase?.feature;
  const feature: LiveFeature = explicitFeature ?? (snapshot.explaining || snapshot.selectedText ? 'explain' : 'overview');
  const tour = feature === 'overview';
  const [tourIndex, setTourIndex] = useState(0);
  const configuredInterval = config?.tourIntervalMs;
  const tourInterval = typeof configuredInterval === 'number' && Number.isFinite(configuredInterval) && configuredInterval >= 1000
    ? configuredInterval
    : 10000;

  useEffect(() => {
    if (!tour || hidden) return undefined;
    const timer = window.setInterval(() => setTourIndex(index => (index + 1) % TOUR.length), tourInterval);
    return () => window.clearInterval(timer);
  }, [tour, hidden, tourInterval]);

  const capability = TOUR[tourIndex];
  const shownFeature: TourFeature = tour ? capability.id : feature as SpecificFeature;
  const english = displayLiveText(snapshot.english).trim();
  const translation = snapshot.settings.showTranslation ? displayLiveText(snapshot.translation).trim() : '';
  const cta = useMemo(() => {
    const resolved = resolveProductCta(config?.cta);
    if (resolved.qrImageSrc) return resolved;
    return {
      ...resolved,
      qrImageSrc: releaseQrImage,
      qrAlt: config?.cta?.qrAlt?.trim() || 'LEP 产品下载二维码',
      qrHint: undefined
    };
  }, [config?.cta]);
  const cameraLayout = resolveCameraLayout(
    snapshot.settings.reserveCamera,
    config?.camera?.layout,
    snapshot.settings.cameraLayout
  );
  const cameraNode = cameraLayout === 'off' ? null : <CameraSlot layout={cameraLayout} config={config} />;

  return <section className="product-stage" aria-label="LEP 产品直播演示" data-product-stage>
    <div className="product-stage__frame" data-safe={snapshot.settings.safeMargins ? 'true' : 'false'} data-private={hidden ? 'true' : 'false'} data-camera-layout={cameraLayout}>
      <div className="product-stage__content">
        <header className="product-stage__header" hidden={hidden}>
          <div className="product-stage__brand"><strong>LEP</strong><span>AI 英语学习播放器</span></div>
          <p>把喜欢的视频变成英语学习材料</p>
          {snapshot.explaining && <span className="product-stage__ai-status" role="status">AI 正在生成…</span>}
        </header>
        <div className="product-stage__video" aria-label="直播视频区域" aria-hidden={hidden || undefined} style={{ visibility: hidden ? 'hidden' : undefined }}>
          {video}
          {!hidden && cameraLayout === 'pip' && cameraNode}
          {!hidden && !snapshot.mediaUrl && <div className="product-stage__waiting">等待打开英语视频</div>}
        </div>
        {!hidden && <>
          <section
            className="product-stage__captions"
            aria-label="当前字幕，可滚动查看"
            tabIndex={0}
            data-scrollable="true"
          >
            {english
              ? <p lang="en" className={english.length > 85 ? 'product-stage__english product-stage__english--long' : 'product-stage__english'}>
                  <HighlightedCaption text={english} selection={feature === 'explain' ? snapshot.selectedText : ''} />
                </p>
              : <p className="product-stage__caption-empty">{translation ? '当前中文字幕' : '播放时同步显示字幕'}</p>}
            {translation && <p className="product-stage__translation" lang="zh-CN">{translation}</p>}
          </section>
          <section className="product-stage__feature" aria-label="产品功能展示" data-feature={shownFeature}>
            <div className="product-stage__eyebrow">{tour ? '功能导览 · 自动轮播' : '当前功能'}<span>{PRODUCT_FEATURE_LABELS[tour ? capability.id : feature]}</span></div>
            <div className="product-stage__body" tabIndex={0} data-scrollable="true">
              {tour
                ? <ActualFeature snapshot={snapshot} feature={capability.id} mode="tour" config={config} />
                : <ActualFeature snapshot={snapshot} feature={feature as SpecificFeature} mode="manual" config={config} />}
            </div>
            {tour && <div className="product-stage__tour" aria-label={`功能导览第 ${tourIndex + 1} 项，共 ${TOUR.length} 项`}>
              {TOUR.map((item, i) => <span key={item.id} data-current={i === tourIndex ? 'true' : 'false'} />)}
            </div>}
          </section>
          <footer className="product-stage__footer">
            <div className="product-stage__cta" aria-label="产品获取入口">
              <QrSlot cta={cta} />
              <div className="product-stage__cta-copy">
                <strong>{cta.brand}</strong>
                <span>{cta.websiteLabel}</span>
                <span>{cta.installLabel}</span>
              </div>
            </div>
            {cameraLayout === 'reserve' && cameraNode}
          </footer>
        </>}
      </div>
      {hidden && <div className="product-stage__privacy" role="status"><strong>LEP</strong><p>隐私模式 · 演示已暂停</p></div>}
    </div>
  </section>;
}
