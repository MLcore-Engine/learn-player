import React, { useEffect, useMemo, useRef } from 'react';
import type { LiveFeature, LiveShowcase, LiveSnapshot } from '../../types/live';
import { splitBilingualCue } from '../../utils/liveSubtitles';
import { displayLiveText as safe } from '../../utils/liveSnapshot';
import { DashboardOutlined, TranslateOutlined, ArticleOutlined, HeadphonesOutlined, StyleOutlined, BarChartOutlined, CalendarTodayOutlined, AutoStoriesOutlined } from '@mui/icons-material';
import './LiveFeaturePanel.css';

export interface LiveFeaturePanelProps {
  snapshot: LiveSnapshot;
  showcase: LiveShowcase;
  onFeatureChange?: (feature: LiveFeature) => void;
  onOpenWorkspace?: (feature: LiveFeature) => void;
  onSeek?: (time: number) => void;
  onCaptureSentence?: () => void;
  onSaveSentence?: () => void;
}

const FEATURES = [
  { id: 'overview', label: '学习概览', Icon: DashboardOutlined },
  { id: 'explain', label: 'AI讲解', Icon: TranslateOutlined },
  { id: 'transcript', label: '双语文稿', Icon: ArticleOutlined },
  { id: 'sentence', label: '单句精听', Icon: HeadphonesOutlined },
  { id: 'review', label: '生词复习', Icon: StyleOutlined },
  { id: 'stats', label: '学习统计', Icon: BarChartOutlined },
  { id: 'plan', label: '学习计划', Icon: CalendarTodayOutlined },
  { id: 'summary', label: '总结·故事', Icon: AutoStoriesOutlined }
] as const;

function duration(seconds: number): string {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  if (value < 60) return `${value} 秒`;
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  return [hours ? `${hours} 小时` : '', minutes ? `${minutes} 分钟` : ''].filter(Boolean).join(' ');
}

function stamp(seconds: number): string {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

function inline(text: string): React.ReactNode[] {
  return safe(text).split(/(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*\n]+\*|_[^_\n]+_)/g).map((part, index) => {
    if (/^(\*\*|__).+\1$/.test(part)) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (/^(`).+\1$/.test(part)) return <code key={index}>{part.slice(1, -1)}</code>;
    if (/^(\*|_).+\1$/.test(part)) return <em key={index}>{part.slice(1, -1)}</em>;
    return <React.Fragment key={index}>{part}</React.Fragment>;
  });
}

export function LiveExplanation({ snapshot, host = false }: { snapshot: LiveSnapshot; host?: boolean }) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(true);
  const blocks = useMemo(() => {
    const result: Array<{ type: 'p' | 'h' | 'ul' | 'ol'; text: string }> = [];
    let paragraph: string[] = [];
    const flush = (): void => { if (paragraph.length) { result.push({ type: 'p', text: paragraph.join(' ') }); paragraph = []; } };
    safe(snapshot.explanation).replace(/\r\n?/g, '\n').split('\n').forEach(line => {
      const text = line.trim();
      if (!text) { flush(); return; }
      const heading = /^#{1,6}\s+(.+)$/.exec(text);
      const bullet = /^[-*+]\s+(.+)$/.exec(text);
      const ordered = /^\d+[.)]\s+(.+)$/.exec(text);
      if (heading || bullet || ordered) {
        flush();
        result.push({ type: heading ? 'h' : bullet ? 'ul' : 'ol', text: (heading || bullet || ordered)?.[1] ?? '' });
      } else paragraph.push(text);
    });
    flush();
    return result;
  }, [snapshot.explanation]);

  useEffect(() => {
    if (bodyRef.current && followRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [snapshot.explanation, snapshot.explaining]);

  return <div
    className="live-stage__explanation-body"
    ref={bodyRef}
    role="region"
    aria-label="AI 解释内容，可滚动查看"
    tabIndex={0}
    onScroll={event => {
      const element = event.currentTarget;
      followRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 28;
    }}
  >
    {blocks.length ? blocks.map((block, index) => {
      const content = inline(block.text);
      if (block.type === 'h') return <h3 key={index}>{content}</h3>;
      if (block.type === 'ul') return <ul key={index}><li>{content}</li></ul>;
      if (block.type === 'ol') return <ol key={index}><li>{content}</li></ol>;
      return <p key={index}>{content}</p>;
    }) : <p className="live-stage__thinking">{snapshot.explaining ? '正在整理解释…' : host ? '点击字幕中的单词或「解释整句」，查看 AI 讲解。' : '等待主播讲解'}</p>}
  </div>;
}

const LiveFeaturePanel: React.FC<LiveFeaturePanelProps> = ({
  snapshot, showcase, onFeatureChange, onOpenWorkspace, onSeek, onCaptureSentence, onSaveSentence
}) => {
  const feature = showcase.feature;
  const host = Boolean(onOpenWorkspace || onFeatureChange);
  const statsVisible = snapshot.settings.showStats;
  const review = showcase.review;
  const currentCue = showcase.transcript.find(cue => cue.current);
  const sentence = showcase.sentence;
  const progress = Math.min(100, Math.max(0, snapshot.totalSeconds / 36000));
  const learned = snapshot.todayLearned === null ? null : Math.max(0, Math.round(snapshot.todayLearned));
  const learnedLabel = learned === null ? '—' : `${learned} 条`;

  return (
    <section className="live-stage__explanation live-feature-panel" aria-label="学习功能展示" data-feature={feature}>
      <header className="live-stage__card-header live-feature-panel__header">
        <div className="live-feature-panel__title">
          <h2>{FEATURES.find(item => item.id === feature)?.label ?? 'AI讲解'}</h2>
          {feature === 'explain' && snapshot.selectedText && <span className="live-feature-panel__selection" title={safe(snapshot.selectedText)}>{safe(snapshot.selectedText)}</span>}
        </div>
        {feature === 'explain' && snapshot.explaining && <span role="status">正在解释…</span>}
        {host && onOpenWorkspace && (
          <button type="button" className="live-feature-panel__workspace" onClick={() => onOpenWorkspace(feature)}>
            打开完整学习面板 <span aria-hidden="true">↗</span>
          </button>
        )}
      </header>

      <div className="live-feature-panel__body" role="region" aria-label={`${FEATURES.find(item => item.id === feature)?.label ?? 'AI讲解'}内容`} tabIndex={0}>
        {feature === 'overview' && (
          <div className="live-feature-panel__stack">
            <div className="live-feature-panel__hero">
              <span className="live-feature-panel__eyebrow">今日学习</span>
              {statsVisible ? (
                <>
                  <strong>{duration(snapshot.todaySeconds)}</strong>
                  <div className="live-feature-panel__chips">
                    <span>学习 <b>{learnedLabel}</b></span>
                    {review && <span>待复习 <b>{review.due}</b></span>}
                    {review && <span>已掌握 <b>{review.mastered}</b></span>}
                  </div>
                </>
              ) : <p className="live-feature-panel__muted">统计展示已关闭</p>}
            </div>
            {statsVisible && (
              <div className="live-feature-panel__section">
                <div className="live-feature-panel__section-title"><span>1000 小时目标</span><b>{(snapshot.totalSeconds / 3600).toFixed(1)} h</b></div>
                <div className="live-feature-panel__progress" role="progressbar" aria-label="1000 小时学习目标" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Number(progress.toFixed(2))}>
                  <span style={{ width: `${progress}%` }} />
                </div>
                <p className="live-feature-panel__muted">已完成 {progress < 0.1 ? progress.toFixed(2) : progress.toFixed(1)}%</p>
              </div>
            )}
            {statsVisible && showcase.records.length > 0 && <div className="live-feature-panel__section">
              <div className="live-feature-panel__section-title">今日学过的词句</div>
              <div className="live-feature-panel__chips">{showcase.records.map((record, index) => <span key={index}>{safe(record)}</span>)}</div>
            </div>}
            {statsVisible && showcase.plan && <div className="live-feature-panel__section">
              <div className="live-feature-panel__section-title"><span>学习计划 · {showcase.plan.days} 天</span><b>{Math.round(showcase.plan.progress)}%</b></div>
              <div className="live-feature-panel__progress"><span style={{ width: `${Math.min(100, Math.max(0, showcase.plan.progress))}%` }} /></div>
            </div>}
            {!showcase.records.length && currentCue && currentCue.text !== [snapshot.english, snapshot.translation].filter(Boolean).join('\n') && <div className="live-feature-panel__section live-feature-panel__caption">
              <span className="live-feature-panel__eyebrow">当前文稿</span><p>{safe(currentCue.text)}</p>
            </div>}
            {!showcase.transcript.length && <p className="live-feature-panel__muted">加载字幕后即可点词查义、逐句精听和收藏。</p>}
          </div>
        )}

        {feature === 'explain' && <LiveExplanation snapshot={snapshot} host={host} />}

        {feature === 'transcript' && (
          showcase.transcript.length ? <div className="live-feature-panel__cues">
            {showcase.transcript.map((cue, index) => {
              const { english, translation } = splitBilingualCue({ start: cue.time, end: cue.time + 1, text: cue.text });
              const content = <><span className="live-feature-panel__time">{stamp(cue.time)}</span><span className="live-feature-panel__cue-copy"><span lang="en">{safe(english)}</span>{snapshot.settings.showTranslation && translation && <small lang="zh-CN">{safe(translation)}</small>}</span></>;
              return host && onSeek
                ? <button type="button" className="live-feature-panel__cue" data-current={cue.current} key={`${cue.time}-${index}`} onClick={() => onSeek(cue.time)} aria-label={`跳转到 ${stamp(cue.time)} ${safe(cue.text)}`}>{content}</button>
                : <div className="live-feature-panel__cue" data-current={cue.current} key={`${cue.time}-${index}`}>{content}</div>;
            })}
          </div> : <div className="live-feature-panel__empty"><b>暂无字幕</b><p>视频开始后，这里会显示双语内容。{host && onSeek ? '点击字幕可跳转播放。' : '双语对照，逐句理解。'}</p></div>
        )}

        {feature === 'sentence' && (
          sentence ? <div className="live-feature-panel__stack">
            <div className="live-feature-panel__section">
              <div className="live-feature-panel__section-title"><span>精听片段</span><b>{stamp(sentence.start)} – {stamp(sentence.end)}</b></div>
              <p className="live-feature-panel__sentence-text" lang="en">{safe(sentence.text)}</p>
              <span className="live-feature-panel__status" data-saved={sentence.saved}>{sentence.saved ? '✓ 已收藏单句原声' : '已提取 · 未收藏'}</span>
            </div>
            {host && (onCaptureSentence || onSaveSentence) && <div className="live-feature-panel__actions">
              {onCaptureSentence && <button type="button" onClick={onCaptureSentence}>重新捕获</button>}
              {onSaveSentence && <button type="button" className="live-feature-panel__primary" onClick={onSaveSentence} disabled={sentence.saved}>{sentence.saved ? '已保存' : '保存句子'}</button>}
            </div>}
            <p className="live-feature-panel__muted">支持单句循环、倍速、盲听、听写判分和收藏。</p>
          </div> : <div className="live-feature-panel__empty"><b>还没有精听句子</b><p>播放视频后，{host && onCaptureSentence ? '点击「捕获当前句」开始单句精听。' : '捕获的句子会显示在这里。'}</p>{host && onCaptureSentence && <button type="button" className="live-feature-panel__primary" onClick={onCaptureSentence}>捕获当前句</button>}</div>
        )}

        {feature === 'review' && (
          !statsVisible ? <div className="live-feature-panel__empty"><b>复习统计已隐藏</b><p>关闭统计展示时，不公开学习数据。</p></div>
            : review ? <div className="live-feature-panel__stack">
              {showcase.reviewCard && <div className="live-feature-panel__section">
                <div className="live-feature-panel__section-title">{showcase.reviewCard.revealed ? '答案 · 掌握程度评分' : '间隔复习 · 问题'}</div>
                <p className="live-feature-panel__sentence-text">{safe(showcase.reviewCard.question)}</p>
                {showcase.reviewCard.revealed && <p>{inline(showcase.reviewCard.answer)}</p>}
              </div>}
              <div className="live-feature-panel__metrics">
                <div><b>{review.due}</b><span>待复习</span></div><div><b>{review.mastered}</b><span>已掌握</span></div><div><b>{review.total}</b><span>总生词</span></div>
              </div>
              <div className="live-feature-panel__chips"><span>今日复习 <b>{review.today}</b></span><span>连续 <b>{review.streak} 天</b></span></div>
              <p className="live-feature-panel__muted">{review.due > 0 ? '到期内容已就绪，趁热完成今天的复习。' : '当前没有到期生词，保持节奏。'}</p>
            </div> : <div className="live-feature-panel__empty"><b>复习数据暂未提供</b><p>生词保存后，可在这里看到待复习、已掌握和连续学习天数。</p></div>
        )}

        {feature === 'stats' && (
          !statsVisible ? <div className="live-feature-panel__empty"><b>学习统计已隐藏</b><p>宿主已关闭公开统计展示。</p></div>
            : <div className="live-feature-panel__stack">
              <div className="live-feature-panel__metrics">
                <div><b>{duration(snapshot.todaySeconds)}</b><span>今日时长</span></div><div><b>{learnedLabel}</b><span>今日学习</span></div><div><b>{(snapshot.totalSeconds / 3600).toFixed(1)}h</b><span>累计时长</span></div>
              </div>
              {review && <div className="live-feature-panel__section"><div className="live-feature-panel__section-title"><span>连续学习</span><b>{review.streak} 天</b></div><p className="live-feature-panel__muted">保持连续学习，让积累成为习惯。</p></div>}
              <p className="live-feature-panel__muted">来自真实学习记录{snapshot.todayLearned === null ? ' · 今日学习条数暂未提供' : '，持续积累可见的进步'}。</p>
            </div>
        )}

        {feature === 'plan' && (
          !statsVisible ? <div className="live-feature-panel__empty"><b>学习计划已隐藏</b></div> : showcase.plan ? <div className="live-feature-panel__stack">
            <div className="live-feature-panel__hero"><span className="live-feature-panel__eyebrow">当前学习计划</span><strong>{Math.min(100, Math.max(0, Math.round(showcase.plan.progress)))}%</strong><p>{safe(showcase.plan.goal)}</p></div>
            <div className="live-feature-panel__progress" role="progressbar" aria-label="学习计划进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.max(0, showcase.plan.progress))}><span style={{ width: `${Math.min(100, Math.max(0, showcase.plan.progress))}%` }} /></div>
              <p className="live-feature-panel__muted">计划周期 {Math.max(0, showcase.plan.days)} 天</p>
          </div> : <div className="live-feature-panel__empty"><b>还没有学习计划</b><p>设定目标后，这里会显示真实计划进度。</p></div>
        )}

        {feature === 'summary' && (
          !statsVisible ? <div className="live-feature-panel__empty"><b>学习总结已隐藏</b><p>关闭统计展示时，不公开学习记录。</p></div>
            : <div className="live-feature-panel__stack">
              {showcase.story && <div className="live-feature-panel__section">
                <div className="live-feature-panel__section-title">AI 故事 · 原声跟读</div>
                {showcase.story.blind ? <p>正在盲听故事原声</p> : <><b>{safe(showcase.story.title)}</b><p lang="en">{safe(showcase.story.english)}</p>{snapshot.settings.showTranslation && <p lang="zh-CN">{safe(showcase.story.translation)}</p>}</>}
              </div>}
              <div className="live-feature-panel__section"><div className="live-feature-panel__section-title">今日学习记录</div></div>
              {showcase.records.length ? <ol className="live-feature-panel__records">{showcase.records.map((record, index) => <li key={index}>{safe(record)}</li>)}</ol> : <p className="live-feature-panel__muted">开始学习后，最近的内容会汇总在这里。</p>}
              <p className="live-feature-panel__muted">完整学习面板还支持故事练习与 PDF 导出，把积累变成自己的英语故事。</p>
            </div>
        )}
      </div>

      <nav className="live-feature-panel__nav" aria-label="直播学习功能">
        {FEATURES.map(item => host && onFeatureChange ? (
          <button type="button" key={item.id} data-active={feature === item.id} aria-pressed={feature === item.id} onClick={() => onFeatureChange(item.id)}>
            <item.Icon aria-hidden="true" /><span>{item.label}</span>
          </button>
        ) : <span key={item.id} data-active={feature === item.id} aria-current={feature === item.id ? 'page' : undefined}><item.Icon aria-hidden="true" /><span>{item.label}</span></span>)}
      </nav>
    </section>
  );
};

export default LiveFeaturePanel;
