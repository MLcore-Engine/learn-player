import React from 'react';
import { act, render, screen, within } from '@testing-library/react';
import ProductLiveStage, { productExcerpt } from './ProductLiveStage';
import { DEFAULT_LIVE_SETTINGS, EMPTY_LIVE_SHOWCASE, EMPTY_LIVE_SNAPSHOT, type LiveSnapshot } from '../../types/live';

const video = <video aria-label="真实直播视频" />;
const snapshot = (value: Partial<LiveSnapshot> = {}): LiveSnapshot => ({
  ...EMPTY_LIVE_SNAPSHOT,
  observedAt: Date.now(),
  mediaUrl: 'http://127.0.0.1:8765/live/test/media',
  english: 'I could not agree more.',
  translation: '我完全同意。',
  showcase: EMPTY_LIVE_SHOWCASE,
  ...value
});

describe('ProductLiveStage', () => {
  it('shows actual subtitles, product identity, a labelled tour, CTA and no audience controls', () => {
    render(<ProductLiveStage snapshot={snapshot()} video={video} />);
    expect(screen.getByText('AI 英语学习播放器')).toBeVisible();
    expect(screen.getByText('I could not agree more.')).toBeVisible();
    expect(screen.getByText('我完全同意。')).toBeVisible();
    expect(screen.getByText('功能导览 · 自动轮播')).toBeVisible();
    expect(screen.getByText('点击字幕，AI 即时讲解')).toBeVisible();
    expect(screen.getByText('GitHub · MLcore-Engine/learn-player')).toBeVisible();
    expect(screen.getByText('下载安装 · Releases')).toBeVisible();
    expect(screen.getByRole('img', { name: 'LEP 产品下载二维码' })).toBeVisible();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('cycles only the labelled overview tour and shows real feature data as it advances', () => {
    jest.useFakeTimers();
    try {
      const data = {
        ...EMPTY_LIVE_SHOWCASE,
        feature: 'overview' as const,
        transcript: [
          { time: 1, text: 'Previous cue\n前一句', current: false },
          { time: 2, text: 'Active cue\n正在播放', current: true },
          { time: 3, text: 'Next cue\n下一句', current: false }
        ],
        sentence: { text: 'A real captured sentence.', start: 6, end: 10, saved: true }
      };
      render(<ProductLiveStage snapshot={snapshot({
        selectedText: 'agree',
        explanation: '**agree** v. 同意',
        position: 7,
        rate: 1.25,
        playing: true,
        showcase: data
      })} video={video} />);
      const feature = screen.getByRole('region', { name: '产品功能展示' });
      expect(feature).toHaveAttribute('data-feature', 'explain');
      expect(within(feature).getByText('v. 同意')).toBeVisible();

      act(() => jest.advanceTimersByTime(10000));
      expect(feature).toHaveAttribute('data-feature', 'transcript');
      expect(within(feature).getByText('Active cue')).toBeVisible();
      expect(within(feature).getByText('Active cue').closest('[data-current]')).toHaveAttribute('data-current', 'true');

      act(() => jest.advanceTimersByTime(10000));
      expect(feature).toHaveAttribute('data-feature', 'sentence');
      expect(within(feature).getByText('A real captured sentence.')).toBeVisible();
      expect(within(feature).getByText('倍速 1.25×')).toBeVisible();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not let AI explaining override an explicit host feature and keeps overview auto', () => {
    jest.useFakeTimers();
    try {
      const { rerender } = render(<ProductLiveStage snapshot={snapshot({
        explaining: true,
        selectedText: 'agree',
        explanation: '**agree** v. 同意',
        showcase: {
          ...EMPTY_LIVE_SHOWCASE,
          feature: 'sentence',
          sentence: { text: 'The presenter chose this sentence.', start: 2, end: 5, saved: false }
        }
      })} video={video} />);
      const feature = screen.getByRole('region', { name: '产品功能展示' });
      expect(feature).toHaveAttribute('data-feature', 'sentence');
      expect(screen.getByText('当前功能')).toBeVisible();
      expect(screen.queryByText('功能导览 · 自动轮播')).not.toBeInTheDocument();
      expect(within(feature).getByText('The presenter chose this sentence.')).toBeVisible();
      expect(within(feature).queryByText('v. 同意')).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('AI 正在生成…');
      act(() => jest.advanceTimersByTime(30000));
      expect(feature).toHaveAttribute('data-feature', 'sentence');

      rerender(<ProductLiveStage snapshot={snapshot({
        explaining: true,
        selectedText: 'agree',
        explanation: '**agree** v. 同意',
        showcase: { ...EMPTY_LIVE_SHOWCASE, feature: 'overview' }
      })} video={video} />);
      expect(screen.getByText('功能导览 · 自动轮播')).toBeVisible();
      expect(feature).toHaveAttribute('data-feature', 'explain');
    } finally {
      jest.useRealTimers();
    }
  });

  it('never exposes private data, unrevealed review answers, or hidden statistics', () => {
    const data = { ...EMPTY_LIVE_SHOWCASE, feature: 'review' as const, reviewCard: { question: 'Actual question', answer: 'Private answer', revealed: false } };
    const { rerender } = render(<ProductLiveStage snapshot={snapshot({ showcase: data })} video={video} />);
    expect(screen.getByText('Actual question')).toBeVisible();
    expect(screen.queryByText('Private answer')).not.toBeInTheDocument();
    expect(screen.getByText('翻卡后显示答案，再选择记忆评分。')).toBeVisible();

    rerender(<ProductLiveStage snapshot={snapshot({ showcase: { ...data, reviewCard: { ...data.reviewCard, revealed: true } } })} video={video} />);
    expect(screen.getByText('Private answer')).toBeVisible();
    expect(screen.getByText('答案已翻开')).toBeVisible();

    rerender(<ProductLiveStage snapshot={snapshot({ showcase: { ...data, reviewCard: { ...data.reviewCard, revealed: true } }, settings: { ...DEFAULT_LIVE_SETTINGS, showStats: false } })} video={video} />);
    expect(screen.queryByText('Actual question')).not.toBeInTheDocument();
    expect(screen.queryByText('Private answer')).not.toBeInTheDocument();
    expect(screen.getByText('个人学习记录已隐藏')).toBeVisible();

    rerender(<ProductLiveStage snapshot={snapshot({ showcase: data, hidden: true })} video={video} />);
    expect(screen.getByText('隐私模式 · 演示已暂停')).toBeVisible();
    expect(screen.queryByText('Actual question')).not.toBeInTheDocument();
    expect(screen.queryByText('我完全同意。')).not.toBeInTheDocument();
    expect(screen.queryByText('GitHub · MLcore-Engine/learn-player')).not.toBeInTheDocument();
    expect(screen.getByLabelText('直播视频区域')).toHaveAttribute('aria-hidden', 'true');
  });

  it('shows structured AI sections from the real explanation without truncating it', () => {
    const longContext = Array.from({ length: 14 }, (_, index) => `语境说明 ${index + 1}：这里是真实的上下文分析，不能被省略。`).join('\n');
    const explanation = [
      '1. **agree** `/əˈɡriː/` **v.** 同意；赞成',
      '2. **example**：I could not agree more.（我完全同意。）',
      '3. **背景知识**：',
      longContext
    ].join('\n');
    render(<ProductLiveStage snapshot={snapshot({
      selectedText: 'agree',
      explanation,
      showcase: { ...EMPTY_LIVE_SHOWCASE, feature: 'explain' }
    })} video={video} />);
    const feature = screen.getByRole('region', { name: '产品功能展示' });
    expect(feature.querySelector('.product-stage__explain')).toHaveAttribute('data-structured', 'true');
    expect(within(feature).getByText('单词 / 短语')).toBeVisible();
    expect(within(feature).getByText('agree')).toBeVisible();
    expect(within(feature).getByText('释义')).toBeVisible();
    expect(within(feature).getByText(/同意；赞成/)).toBeVisible();
    expect(within(feature).getByText('例句')).toBeVisible();
    expect(within(feature).getByText('I could not agree more.（我完全同意。）')).toBeVisible();
    expect(within(feature).getByText('语境')).toBeVisible();
    const context = feature.querySelector('[data-section="context"]');
    expect(context).toHaveTextContent('语境说明 1');
    expect(context).toHaveTextContent('语境说明 14');
    expect(context?.textContent).not.toContain('…');
  });

  it('does not pair a new selection with a stale explanation while AI is generating', () => {
    render(<ProductLiveStage snapshot={snapshot({
      explaining: true,
      selectedText: 'new phrase',
      explanation: 'old explanation from the previous lookup',
      showcase: { ...EMPTY_LIVE_SHOWCASE, feature: 'explain' }
    })} video={video} />);
    const feature = screen.getByRole('region', { name: '产品功能展示' });
    expect(within(feature).getByText('new phrase')).toBeVisible();
    expect(within(feature).getByText('AI 正在生成讲解…')).toBeVisible();
    expect(within(feature).queryByText('old explanation from the previous lookup')).not.toBeInTheDocument();
  });

  it('shows real sentence listening progress, rate, loop state and saved status', () => {
    render(<ProductLiveStage snapshot={snapshot({
      position: 7,
      rate: 1.25,
      playing: true,
      showcase: {
        ...EMPTY_LIVE_SHOWCASE,
        feature: 'sentence',
        sentence: { text: 'A captured sentence.', start: 6, end: 10, saved: true }
      }
    })} video={video} config={{ sentence: { activeLoop: 2, loopCount: 4 } }} />);
    const feature = screen.getByRole('region', { name: '产品功能展示' });
    expect(within(feature).getByText('A captured sentence.')).toBeVisible();
    expect(within(feature).getByText('0:06 – 0:10 · 已收藏单句原声')).toBeVisible();
    expect(within(feature).getByText('第 2 / 4 轮')).toBeVisible();
    expect(within(feature).getByText('倍速 1.25×')).toBeVisible();
    expect(within(feature).getByText('循环播放中')).toBeVisible();
    expect(within(feature).getByRole('progressbar', { name: '单句循环进度' })).toHaveAttribute('aria-valuenow', '25');
  });

  it('highlights review flip, rating and the next review decision', () => {
    const data = {
      ...EMPTY_LIVE_SHOWCASE,
      feature: 'review' as const,
      review: { total: 12, due: 3, mastered: 5, today: 2, streak: 4 },
      reviewCard: { question: 'What does glimpse mean?', answer: '一瞥；短暂的感受', revealed: false }
    };
    const { rerender } = render(<ProductLiveStage snapshot={snapshot({ showcase: data })} video={video} />);
    const feature = screen.getByRole('region', { name: '产品功能展示' });
    expect(within(feature).getByText('待翻卡')).toBeVisible();
    expect(within(feature).getByText('What does glimpse mean?')).toBeVisible();
    expect(within(feature).queryByText('一瞥；短暂的感受')).not.toBeInTheDocument();
    expect(within(feature).getByRole('group', { name: '复习评分' })).toHaveTextContent('忘记模糊记得熟练');
    expect(within(feature).getByText('下次复习：评分后按掌握程度自动安排')).toBeVisible();
    expect(within(feature).getByText('待复习').parentElement).toHaveTextContent('3');

    rerender(<ProductLiveStage snapshot={snapshot({ showcase: { ...data, reviewCard: { ...data.reviewCard, revealed: true } } })}
      video={video} config={{ review: { rating: 'good', nextReviewLabel: '明天 20:00' } }} />);
    expect(within(feature).getByText('答案已翻开')).toBeVisible();
    expect(within(feature).getByText('一瞥；短暂的感受')).toBeVisible();
    expect(within(feature).getByText('记得')).toHaveAttribute('data-selected', 'true');
    expect(within(feature).getByText('下次复习：明天 20:00')).toBeVisible();
  });

  it('shows concrete plan tasks and today check-in records', () => {
    render(<ProductLiveStage snapshot={snapshot({
      showcase: {
        ...EMPTY_LIVE_SHOWCASE,
        feature: 'plan',
        plan: { days: 7, progress: 43, goal: '1. 复习 20 个生词；2. 精听 3 句' },
        records: ['复习生词 20 个', '精听一句并跟读']
      }
    })} video={video} />);
    const feature = screen.getByRole('region', { name: '产品功能展示' });
    expect(within(feature).getByText('复习 20 个生词')).toBeVisible();
    expect(within(feature).getByText('精听 3 句')).toBeVisible();
    expect(within(feature).getByRole('progressbar', { name: '学习计划打卡进度' })).toHaveAttribute('aria-valuenow', '43');
    expect(within(feature).getByText('今日打卡')).toBeVisible();
    expect(within(feature).getByText('2 项')).toBeVisible();
    expect(within(feature).getByText('复习生词 20 个').parentElement).toHaveTextContent('✓');
  });

  it('respects translation, camera reservation and actual captured sentence state', () => {
    render(<ProductLiveStage snapshot={snapshot({
      settings: { ...DEFAULT_LIVE_SETTINGS, showTranslation: false, reserveCamera: true },
      showcase: { ...EMPTY_LIVE_SHOWCASE, feature: 'sentence', sentence: { text: 'A captured sentence.', start: 6, end: 10, saved: true } }
    })} video={video} />);
    expect(screen.queryByText('我完全同意。')).not.toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: '产品功能展示' })).getByText('A captured sentence.')).toBeVisible();
    expect(screen.getByText('0:06 – 0:10 · 已收藏单句原声')).toBeVisible();
    expect(screen.getByRole('img', { name: '主播摄像头预留区域' })).toBeVisible();
  });

  it('supports configurable CTA entries and safe camera layouts without camera access', () => {
    const { container, rerender } = render(<ProductLiveStage snapshot={snapshot({
      settings: { ...DEFAULT_LIVE_SETTINGS, reserveCamera: true }
    })} video={video} config={{
      cta: {
        brand: '获取 LEP',
        websiteLabel: 'LEP 产品官网',
        websiteUrl: 'https://lep.example.com',
        installLabel: '安装入口',
        installUrl: 'https://lep.example.com/download',
        qrImageSrc: 'data:image/svg+xml;base64,PHN2Zy8+',
        qrAlt: 'LEP 产品二维码'
      },
      camera: { layout: 'pip', label: '主播镜头', ariaLabel: '主播安全画中画区域' }
    }} />);
    expect(screen.getByText('获取 LEP')).toBeVisible();
    expect(screen.getByText('LEP 产品官网')).toBeVisible();
    expect(screen.getByText('安装入口')).toBeVisible();
    expect(screen.getByRole('img', { name: 'LEP 产品二维码' })).toBeVisible();
    const camera = screen.getByRole('img', { name: '主播安全画中画区域' });
    expect(camera).toHaveAttribute('data-layout', 'pip');
    expect(camera).toHaveTextContent('主播镜头');
    expect(camera.closest('.product-stage__video')).toBeInTheDocument();
    expect(container.querySelectorAll('video')).toHaveLength(1);

    rerender(<ProductLiveStage snapshot={snapshot({
      settings: { ...DEFAULT_LIVE_SETTINGS, reserveCamera: true }
    })} video={video} config={{ camera: { layout: 'off' } }} />);
    expect(screen.queryByRole('img', { name: /主播摄像头|主播安全画中画/ })).not.toBeInTheDocument();
    expect(container.querySelector('.product-stage__frame')).toHaveAttribute('data-camera-layout', 'off');
  });

  it('keeps long English subtitles and long explanations in full scrollable regions', () => {
    const longEnglish = 'This is a deliberately long English subtitle line for layout testing without truncation. '.repeat(12).trim();
    const longContext = Array.from({ length: 20 }, (_, index) => `Long context line ${index + 1} keeps the complete real explanation readable.`).join('\n');
    render(<ProductLiveStage snapshot={snapshot({
      english: longEnglish,
      translation: '',
      selectedText: 'agree',
      explanation: `1. **agree** v. 同意\n2. **example**：I agree with this plan.\n3. **背景知识**：\n${longContext}`,
      showcase: { ...EMPTY_LIVE_SHOWCASE, feature: 'explain' }
    })} video={video} />);
    expect(screen.getByText(longEnglish)).toBeVisible();
    const captions = screen.getByRole('region', { name: '当前字幕，可滚动查看' });
    expect(captions).toHaveAttribute('data-scrollable', 'true');
    expect(captions).toHaveAttribute('tabindex', '0');
    const body = screen.getByRole('region', { name: '产品功能展示' }).querySelector('.product-stage__body');
    expect(body).toHaveAttribute('data-scrollable', 'true');
    expect(body).toHaveAttribute('tabindex', '0');
    expect(body).toHaveTextContent('Long context line 1');
    expect(body).toHaveTextContent('Long context line 20');
    expect(body?.textContent).not.toContain('…');
  });

  it('shows a continuous transcript, highlights the current cue and hides translations when requested', () => {
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollIntoView = jest.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
    try {
      const cues = [
        { time: 1, text: 'Cue one\n第一句', current: false },
        { time: 2, text: 'Cue two\n第二句', current: false },
        { time: 3, text: 'Cue three\n第三句', current: false },
        { time: 4, text: 'Cue four\n第四句', current: false },
        { time: 5, text: 'Active cue\n正在播放', current: true },
        { time: 6, text: 'Cue six\n第六句', current: false },
        { time: 7, text: 'Keep learning. 继续学习。', current: false }
      ];
      const { rerender } = render(<ProductLiveStage snapshot={snapshot({
        settings: { ...DEFAULT_LIVE_SETTINGS, showTranslation: false },
        showcase: { ...EMPTY_LIVE_SHOWCASE, feature: 'transcript', transcript: cues }
      })} video={video} />);
      const transcript = screen.getByRole('region', { name: '双语文稿，随播放自动滚动' });
      expect(transcript).toHaveAttribute('data-scrollable', 'true');
      expect(within(transcript).getByText('Cue one')).toBeVisible();
      expect(within(transcript).getByText('Cue four')).toBeVisible();
      expect(within(transcript).getByText('Active cue').closest('[data-current]')).toHaveAttribute('data-current', 'true');
      expect(within(transcript).getByText('Cue six')).toBeVisible();
      expect(within(transcript).getByText('Keep learning.')).toBeVisible();
      expect(within(transcript).queryByText('正在播放')).not.toBeInTheDocument();
      expect(within(transcript).queryByText('继续学习。')).not.toBeInTheDocument();
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'auto' });

      rerender(<ProductLiveStage snapshot={snapshot({
        settings: { ...DEFAULT_LIVE_SETTINGS, showTranslation: true },
        showcase: {
          ...EMPTY_LIVE_SHOWCASE,
          feature: 'transcript',
          transcript: cues.map((cue, index) => ({ ...cue, current: index === 6 }))
        }
      })} video={video} />);
      expect(within(transcript).getByText('Keep learning.')).toBeVisible();
      expect(within(transcript).getByText('继续学习。')).toBeVisible();
      expect(within(transcript).getByText('Keep learning.').closest('[data-current]')).toHaveAttribute('data-current', 'true');
      expect(scrollIntoView).toHaveBeenCalledTimes(2);
    } finally {
      if (originalScrollIntoView) {
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: originalScrollIntoView });
      } else {
        delete (HTMLElement.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView;
      }
    }
  });

  it('bounds explicit excerpts and redacts reasoning, local paths and keys', () => {
    expect(productExcerpt('**agree** v. 同意', 50)).toBe('agree v. 同意');
    expect(productExcerpt('a'.repeat(180), 160)).toHaveLength(160);
    expect(productExcerpt('a'.repeat(180), 160)).toMatch(/…$/);
    const hiddenReasoning = '\u003cthink\u003eprivate reasoning\u003c/think\u003e /Users/adam/private.txt sk-examplekey1234567890';
    expect(productExcerpt(hiddenReasoning, 180)).not.toMatch(/private reasoning|\/Users|sk-example/);
  });

  it('shows real statistics and a full bilingual summary story when available', () => {
    const { rerender } = render(<ProductLiveStage snapshot={snapshot({
      todaySeconds: 125,
      todayLearned: 7,
      totalSeconds: 7200,
      showcase: {
        ...EMPTY_LIVE_SHOWCASE,
        feature: 'stats',
        review: { total: 12, due: 3, mastered: 5, today: 2, streak: 4 }
      }
    })} video={video} />);
    const feature = screen.getByRole('region', { name: '产品功能展示' });
    expect(within(feature).getByText('今日分钟').parentElement).toHaveTextContent('2');
    expect(within(feature).getByText('今日词句').parentElement).toHaveTextContent('7');
    expect(within(feature).getByText('累计小时').parentElement).toHaveTextContent('2.0');
    expect(within(feature).getByText(/连续学习 4 天/)).toBeVisible();

    rerender(<ProductLiveStage snapshot={snapshot({
      showcase: {
        ...EMPTY_LIVE_SHOWCASE,
        feature: 'summary',
        story: {
          title: 'A Real Practice Story',
          english: 'I caught a glimpse of a better way to learn English.',
          translation: '我发现了一种更好的英语学习方式。',
          blind: false
        },
        records: ['glimpse', 'agree']
      }
    })} video={video} />);
    expect(within(feature).getByText('A Real Practice Story')).toBeVisible();
    expect(within(feature).getByText('I caught a glimpse of a better way to learn English.')).toBeVisible();
    expect(within(feature).getByText('我发现了一种更好的英语学习方式。')).toBeVisible();
    expect(within(feature).getByText('glimpse')).toBeVisible();
    expect(within(feature).getByText('agree')).toBeVisible();
  });

  it('shows no blind story text or translation while the presenter is blind listening', () => {
    render(<ProductLiveStage snapshot={snapshot({
      showcase: { ...EMPTY_LIVE_SHOWCASE, feature: 'summary', story: { title: 'Secret title', english: 'Secret story', translation: '秘密', blind: true } }
    })} video={video} />);
    expect(screen.getByText('AI 故事盲听')).toBeVisible();
    expect(screen.queryByText('Secret story')).not.toBeInTheDocument();
    expect(screen.queryByText('秘密')).not.toBeInTheDocument();
  });
});
