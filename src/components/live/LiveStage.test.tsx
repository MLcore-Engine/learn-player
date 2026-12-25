import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { DEFAULT_LIVE_SETTINGS, EMPTY_LIVE_SHOWCASE, EMPTY_LIVE_SNAPSHOT, type LiveFeature, type LiveSnapshot } from '../../types/live';
import LiveStage from './LiveStage';

function snapshot(overrides: Partial<LiveSnapshot> = {}): LiveSnapshot {
  return {
    ...EMPTY_LIVE_SNAPSHOT,
    settings: { ...DEFAULT_LIVE_SETTINGS },
    english: 'Learn English every day.',
    translation: '每天学习英语。',
    todaySeconds: 90,
    totalSeconds: 5400,
    todayLearned: 3,
    ...overrides
  };
}

function videoNode(): React.ReactNode {
  return <video aria-label="测试视频" src="https://loopback.invalid/scoped-video" />;
}

describe('LiveStage', () => {
  it('keeps the same video wrapper and child mounted when leaving portrait mode', () => {
    const { rerender } = render(<LiveStage active={false} snapshot={snapshot()} video={videoNode()} />);
    const slot = screen.getByTestId('live-video-slot');
    const video = screen.getByLabelText('测试视频');
    expect(slot).toBeVisible();
    expect(video).toBeVisible();
    expect(screen.queryByText('LEP')).not.toBeInTheDocument();
    expect(screen.queryByText('Learn English every day.')).not.toBeInTheDocument();

    rerender(<LiveStage active snapshot={snapshot()} video={videoNode()} />);
    expect(screen.getByTestId('live-video-slot')).toBe(slot);
    expect(screen.getByLabelText('测试视频')).toBe(video);
    expect(screen.getByText('LEP')).toBeVisible();
    expect(screen.getByText('Learn English every day.')).toBeVisible();
    expect(document.body).not.toHaveTextContent('loopback.invalid');
    expect(document.body).not.toHaveTextContent('scoped-video');
  });

  it('renders the portrait header, independent subtitles, and safe-area composition by default', () => {
    render(<LiveStage snapshot={snapshot()} video={videoNode()} />);
    expect(screen.getByRole('main', { name: 'LEP 竖屏学习直播' })).toBeInTheDocument();
    expect(screen.getByText('1000 小时英语学习')).toBeVisible();
    expect(screen.getByText('Learn English every day.')).toHaveAttribute('lang', 'en');
    expect(screen.getByText('每天学习英语。')).toHaveAttribute('lang', 'zh-CN');
    expect(screen.getByText('Learn English every day.')).not.toBe(screen.getByText('每天学习英语。'));
    expect(screen.getByRole('region', { name: 'AI 解释' })).toBeInTheDocument();
    expect(document.querySelector('.live-stage__frame')).toHaveAttribute('data-safe-margins', 'true');
    expect(document.querySelector('.live-stage__frame')).toHaveAttribute('data-has-explanation', 'false');
  });

  it.each(['hidden', 'privacy'] as const)('shows only the neutral pause view for %s without unmounting video', (kind) => {
    const privateSnapshot = snapshot(kind === 'hidden'
      ? { hidden: true }
      : { settings: { ...DEFAULT_LIVE_SETTINGS, privacy: true } });
    const { rerender } = render(<LiveStage snapshot={privateSnapshot} video={videoNode()} />);
    const slot = screen.getByTestId('live-video-slot');
    const video = screen.getByLabelText('测试视频');
    expect(screen.getByText('隐私模式')).toBeVisible();
    expect(screen.getByText('学习画面已暂停展示')).toBeVisible();
    expect(slot).toHaveAttribute('aria-hidden', 'true');
    expect(slot).not.toBeVisible();
    expect(video).toBeInTheDocument();
    expect(screen.getByText('Learn English every day.')).not.toBeVisible();
    expect(screen.getByText('每天学习英语。')).not.toBeVisible();

    rerender(<LiveStage snapshot={snapshot({ explanation: 'Visible again' })} video={videoNode()} />);
    expect(screen.getByTestId('live-video-slot')).toBe(slot);
    expect(screen.getByLabelText('测试视频')).toBe(video);
    expect(slot).toBeVisible();
    expect(screen.getByText('Visible again')).toBeVisible();
  });

  it('reports truthful daily time and cumulative hours, including unavailable learned counts', () => {
    render(<LiveStage snapshot={snapshot({ todayLearned: null })} video={videoNode()} />);
    const stats = screen.getByLabelText('学习统计');
    expect(stats).toHaveTextContent('今日 1 分钟 30 秒');
    expect(stats).toHaveTextContent('学习 —');
    expect(stats).toHaveTextContent('累计 1.5 小时');
    expect(stats).not.toHaveTextContent('学习 0');
  });

  it('can hide stats and translation independently while keeping English subtitles', () => {
    render(<LiveStage snapshot={snapshot({
      settings: { ...DEFAULT_LIVE_SETTINGS, showStats: false, showTranslation: false }
    })} video={videoNode()} />);
    expect(screen.getByText('Learn English every day.')).toBeVisible();
    expect(screen.queryByText('每天学习英语。')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('学习统计')).not.toBeInTheDocument();
  });

  it('reserves a neutral camera slot without exposing camera controls', () => {
    const { rerender } = render(<LiveStage snapshot={snapshot()} video={videoNode()} />);
    expect(screen.queryByRole('img', { name: /摄像头预留区/ })).not.toBeInTheDocument();
    rerender(<LiveStage snapshot={snapshot({
      settings: { ...DEFAULT_LIVE_SETTINGS, reserveCamera: true }
    })} video={videoNode()} />);
    expect(screen.getByRole('img', { name: '摄像头预留区，仅显示占位，不访问摄像头' })).toBeVisible();
    expect(screen.queryByLabelText('摄像头预留区，仅显示占位，不访问摄像头')).toHaveTextContent('画面预留');
  });

  it('is read-only for audiences and delegates host-only word and sentence actions', () => {
    const { rerender } = render(<LiveStage snapshot={snapshot()} video={videoNode()} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();

    const onWordSelect = jest.fn();
    const onExplainSentence = jest.fn();
    rerender(<LiveStage snapshot={snapshot()} video={videoNode()} onWordSelect={onWordSelect} onExplainSentence={onExplainSentence} />);
    fireEvent.click(screen.getByRole('button', { name: '查询单词 Learn' }));
    fireEvent.click(screen.getByRole('button', { name: '解释整句：Learn English every day.' }));
    expect(onWordSelect).toHaveBeenCalledWith('Learn');
    expect(onExplainSentence).toHaveBeenCalledTimes(1);
  });

  it('renders limited markdown as React text, strips think blocks, and redacts paths and keys', () => {
    render(<LiveStage snapshot={snapshot({
      explanation: '<think>private reasoning</think>\n**Clear** explanation\n- `safe` item\n/Users/alice/private.mp4 sk-1234567890abcdef\n<img src=x onerror=alert(1)>'
    })} video={videoNode()} />);
    const body = screen.getByRole('region', { name: 'AI 解释内容，可滚动查看' });
    expect(body).toHaveTextContent('Clear explanation');
    expect(body.querySelector('strong')).toHaveTextContent('Clear');
    expect(body.querySelector('code')).toHaveTextContent('safe');
    expect(body.querySelector('li')).toHaveTextContent('safe item');
    expect(body).not.toHaveTextContent('private reasoning');
    expect(body).toHaveTextContent('[路径已隐藏]');
    expect(body).toHaveTextContent('[密钥已隐藏]');
    expect(body.querySelector('img')).toBeNull();
    expect(body).toHaveTextContent('<img src=x onerror=alert(1)>');
  });

  it('shows a static eight-feature navigation and real learning data for audiences', () => {
    render(<LiveStage snapshot={snapshot({
      totalSeconds: 3600,
      showcase: {
        ...EMPTY_LIVE_SHOWCASE,
        feature: 'overview',
        transcript: [{ time: 3, text: 'A real study sentence.', current: true }],
        review: { total: 12, due: 3, mastered: 5, today: 2, streak: 4 }
      }
    })} video={videoNode()} />);
    const nav = screen.getByRole('navigation', { name: '直播学习功能' });
    expect(nav.children).toHaveLength(8);
    expect(nav).toHaveTextContent('学习概览');
    expect(nav).toHaveTextContent('总结·故事');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('A real study sentence.')).toBeVisible();
    expect(screen.getByRole('progressbar', { name: '1000 小时学习目标' })).toHaveAttribute('aria-valuenow', '0.1');
    expect(screen.getByText('待复习').parentElement).toHaveTextContent('3');
  });

  it.each([
    ['overview', '学习概览'], ['explain', 'AI讲解'], ['transcript', '双语文稿'],
    ['sentence', '单句精听'], ['review', '生词复习'], ['stats', '学习统计'],
    ['plan', '学习计划'], ['summary', '总结·故事']
  ] as Array<[LiveFeature, string]>)('renders the selected %s public feature', (feature, label) => {
    render(<LiveStage snapshot={snapshot({
      explanation: '**Existing** AI explanation',
      selectedText: 'selected phrase',
      showcase: {
        feature,
        transcript: [{ time: 4, text: 'Transcript text', current: false }],
        sentence: { text: 'Captured sentence', start: 4, end: 8, saved: false },
        review: { total: 12, due: 3, mastered: 5, today: 2, streak: 4 },
        plan: { days: 6, progress: 42, goal: '每天 20 分钟' },
        records: ['Learned a real sentence']
      }
    })} video={videoNode()} />);
    expect(screen.getByRole('navigation', { name: '直播学习功能' }).querySelector('[aria-current="page"]')).toHaveTextContent(label);
    expect(screen.getByRole('region', { name: `${label}内容` })).toBeVisible();
    if (feature === 'explain') {
      expect(screen.getByRole('region', { name: 'AI 解释内容，可滚动查看' })).toHaveTextContent('Existing AI explanation');
      expect(screen.getByText('selected phrase')).toBeVisible();
    }
  });

  it('delegates host navigation, workspace, seek, capture and save without exposing audience buttons', () => {
    const onFeatureChange = jest.fn();
    const onOpenWorkspace = jest.fn();
    const onSeek = jest.fn();
    const onCaptureSentence = jest.fn();
    const onSaveSentence = jest.fn();
    const props = { onFeatureChange, onOpenWorkspace, onSeek, onCaptureSentence, onSaveSentence };
    const liveSnapshot = snapshot({ showcase: {
      ...EMPTY_LIVE_SHOWCASE,
      feature: 'sentence',
      transcript: [{ time: 12, text: 'Jump here', current: false }],
      sentence: { text: 'Captured sentence', start: 12, end: 15, saved: false }
    } });
    const { rerender } = render(<LiveStage snapshot={liveSnapshot} video={videoNode()} {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /学习概览/ }));
    fireEvent.click(screen.getByRole('button', { name: /打开完整学习面板/ }));
    fireEvent.click(screen.getByRole('button', { name: '重新捕获' }));
    fireEvent.click(screen.getByRole('button', { name: '保存句子' }));
    expect(onFeatureChange).toHaveBeenCalledWith('overview');
    expect(onOpenWorkspace).toHaveBeenCalledWith('sentence');
    expect(onCaptureSentence).toHaveBeenCalledTimes(1);
    expect(onSaveSentence).toHaveBeenCalledTimes(1);

    rerender(<LiveStage snapshot={{ ...liveSnapshot, showcase: { ...liveSnapshot.showcase!, feature: 'transcript' } }} video={videoNode()} {...props} />);
    fireEvent.click(screen.getByRole('button', { name: '跳转到 0:12 Jump here' }));
    expect(onSeek).toHaveBeenCalledWith(12);

    rerender(<LiveStage snapshot={liveSnapshot} video={videoNode()} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('handles truthful empty feature states and hides public study data when stats are off', () => {
    const { rerender } = render(<LiveStage snapshot={snapshot({ showcase: { ...EMPTY_LIVE_SHOWCASE, feature: 'review' } })} video={videoNode()} />);
    expect(screen.getByText('复习数据暂未提供')).toBeVisible();
    rerender(<LiveStage snapshot={snapshot({ settings: { ...DEFAULT_LIVE_SETTINGS, showStats: false }, showcase: {
      ...EMPTY_LIVE_SHOWCASE, feature: 'summary', records: ['Private learning record']
    } })} video={videoNode()} />);
    expect(screen.getByText('学习总结已隐藏')).toBeVisible();
    expect(screen.queryByText('Private learning record')).not.toBeInTheDocument();
  });

  it('keeps all public feature data hidden in privacy mode while the video stays mounted', () => {
    render(<LiveStage snapshot={snapshot({ hidden: true, showcase: {
      ...EMPTY_LIVE_SHOWCASE, feature: 'summary', records: ['Private learning record']
    } })} video={videoNode()} onOpenWorkspace={jest.fn()} />);
    expect(screen.getByText('隐私模式')).toBeVisible();
    expect(screen.getByTestId('live-video-slot')).toBeInTheDocument();
    expect(screen.queryByText('Private learning record')).not.toBeVisible();
  });

  it('supports explicit off and picture-in-picture camera layouts without accessing a camera', () => {
    const base = snapshot({ settings: { ...DEFAULT_LIVE_SETTINGS, reserveCamera: true } });
    const { rerender, container } = render(<LiveStage snapshot={base} video={videoNode()} cameraLayout="off" />);
    expect(screen.queryByRole('img', { name: /摄像头预留区/ })).not.toBeInTheDocument();
    expect(container.querySelector('.live-stage__frame')).toHaveAttribute('data-camera-layout', 'off');

    rerender(<LiveStage snapshot={base} video={videoNode()} cameraLayout="pip" />);
    const camera = screen.getByRole('img', { name: '摄像头预留区，仅显示占位，不访问摄像头' });
    expect(camera).toHaveAttribute('data-layout', 'pip');
    expect(camera.parentElement).toHaveAttribute('data-testid', 'live-video-slot');
    expect(container.querySelectorAll('video')).toHaveLength(1);
  });

  it('keeps long English subtitles and long AI explanations in full scrollable regions', () => {
    const longEnglish = 'This is a deliberately long subtitle line that must remain fully readable in the live stage. '.repeat(12).trim();
    const longExplanation = Array.from({ length: 20 }, (_, index) => `Explanation line ${index + 1} remains available without a seven-line clamp.`).join('\n');
    render(<LiveStage snapshot={snapshot({
      english: longEnglish,
      translation: '',
      explanation: longExplanation
    })} video={videoNode()} />);
    expect(screen.getByText(longEnglish)).toBeVisible();
    const captions = screen.getByRole('region', { name: '当前字幕，可滚动查看' });
    expect(captions).toHaveAttribute('data-scrollable', 'true');
    expect(captions).toHaveAttribute('tabindex', '0');
    const explanation = screen.getByRole('region', { name: 'AI 解释内容，可滚动查看' });
    expect(explanation).toHaveAttribute('tabindex', '0');
    expect(explanation).toHaveTextContent('Explanation line 1');
    expect(explanation).toHaveTextContent('Explanation line 20');
  });

  it('exposes streaming state and keeps one scrollable explanation region across updates', () => {
    const { rerender } = render(<LiveStage snapshot={snapshot({ explanation: 'First', explaining: true })} video={videoNode()} />);
    const body = screen.getByRole('region', { name: 'AI 解释内容，可滚动查看' });
    expect(screen.getByRole('status')).toHaveTextContent('正在解释…');
    expect(body).toHaveAttribute('tabindex', '0');

    rerender(<LiveStage snapshot={snapshot({ explanation: 'First, then more.', explaining: false })} video={videoNode()} />);
    expect(screen.getByRole('region', { name: 'AI 解释内容，可滚动查看' })).toBe(body);
    expect(screen.queryByText('正在解释…')).not.toBeInTheDocument();
  });
});
