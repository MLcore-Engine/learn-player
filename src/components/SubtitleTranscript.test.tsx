import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import type { SubtitleCue } from '../hooks/useSubtitle';
import { learningTheme } from './LearningPanel';

const mockUseVideo = jest.fn();
const mockUseSubtitles = jest.fn();

jest.mock('../contexts/AppContext', () => ({ useVideo: () => mockUseVideo() }));
jest.mock('../contexts/SubtitleContext', () => ({ useSubtitles: () => mockUseSubtitles() }));

import SubtitleTranscript from './SubtitleTranscript';

const cues: SubtitleCue[] = [
  { start: 0, end: 2, text: 'Hello world' },
  { start: 65, end: 68, text: 'A second cue' },
  { start: 120, end: 123, text: 'Third cue' }
];

const makePlayer = (initialTime: number) => {
  let time = initialTime;
  const handlers = new Map<string, Set<() => void>>();
  const player = {
    currentTime: jest.fn(() => time),
    pause: jest.fn(),
    paused: jest.fn(() => true),
    play: jest.fn(async () => {}),
    on: jest.fn((event: string, handler: () => void) => {
      const set = handlers.get(event) ?? new Set<() => void>();
      set.add(handler);
      handlers.set(event, set);
    }),
    off: jest.fn((event: string, handler: () => void) => { handlers.get(event)?.delete(handler); })
  };
  return {
    player,
    setTime: (next: number) => { time = next; },
    emit: (event = 'timeupdate') => { handlers.get(event)?.forEach(handler => handler()); }
  };
};

const setup = (subtitles: SubtitleCue[] = cues, time = 1, videoPath = '/v/movie.mp4') => {
  const playback = makePlayer(time);
  const jumpToTime = jest.fn();
  const onExplain = jest.fn();
  const selectAndLoadSubtitle = jest.fn(async () => true);
  mockUseVideo.mockReturnValue({
    videoPath,
    isLoaded: true,
    playerRef: { current: playback.player },
    videoRef: { current: { currentTime: time } },
    jumpToTime
  });
  mockUseSubtitles.mockReturnValue({ subtitles, loading: false, error: null, selectAndLoadSubtitle });
  const tree = (
    <ThemeProvider theme={learningTheme}>
      <SubtitleTranscript onExplain={onExplain} />
    </ThemeProvider>
  );
  return { playback, jumpToTime, onExplain, selectAndLoadSubtitle, ...render(tree), tree };
};

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('seeks without pausing and filters by timestamp as well as text', () => {
  const { jumpToTime, playback } = setup();
  expect(screen.getByRole('button', { name: '跳转到 00:00' })).toBeInTheDocument();
  expect(screen.getByRole('list', { name: '字幕列表' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '跟随中' })).toHaveAttribute('aria-pressed', 'true');

  fireEvent.click(screen.getByRole('button', { name: '跳转到 01:05' }));
  expect(jumpToTime).toHaveBeenCalledWith(65);
  expect(playback.player.pause).not.toHaveBeenCalled();

  fireEvent.change(screen.getByRole('textbox', { name: '搜索字幕' }), { target: { value: '01:05' } });
  expect(screen.queryByRole('button', { name: '查询单词 Hello' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '查询单词 second' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '返回当前字幕' })).toHaveAttribute('aria-pressed', 'false');
});

it('updates the active row only when the active cue changes', () => {
  const { playback } = setup();
  const firstRow = screen.getByRole('listitem', { current: true });
  expect(firstRow).toHaveAttribute('data-cue-index', '0');

  act(() => {
    playback.setTime(66);
    playback.emit();
    playback.emit();
  });

  expect(screen.getByRole('listitem', { current: true })).toHaveAttribute('data-cue-index', '1');
  expect(screen.getByRole('status')).toHaveTextContent('当前 01:05 – 01:08');
});

it('stops following after manual scroll and returns to the current cue on demand', () => {
  setup(cues, 66);
  const list = screen.getByTestId('subtitle-transcript-list');

  fireEvent.scroll(list, { target: { scrollTop: 40 } });
  expect(screen.getByRole('button', { name: '返回当前字幕' })).toHaveAttribute('aria-pressed', 'false');

  fireEvent.change(screen.getByRole('textbox', { name: '搜索字幕' }), { target: { value: 'third' } });
  fireEvent.click(screen.getByRole('button', { name: '返回当前字幕' }));
  expect(screen.getByRole('textbox', { name: '搜索字幕' })).toHaveValue('');
  expect(screen.getByRole('button', { name: '跟随中' })).toHaveAttribute('aria-pressed', 'true');
});

it('navigates previous and next cues', () => {
  const { playback, jumpToTime } = setup();
  fireEvent.click(screen.getByRole('button', { name: '下一条字幕' }));
  expect(jumpToTime).toHaveBeenLastCalledWith(65);

  act(() => {
    playback.setTime(66);
    playback.emit();
  });
  fireEvent.click(screen.getByRole('button', { name: '上一条字幕' }));
  expect(jumpToTime).toHaveBeenLastCalledWith(0);
});

it('navigates from a subtitle gap to the surrounding cues', () => {
  const { jumpToTime } = setup(cues, 10);
  fireEvent.click(screen.getByRole('button', { name: '下一条字幕' }));
  expect(jumpToTime).toHaveBeenLastCalledWith(65);
  fireEvent.click(screen.getByRole('button', { name: '上一条字幕' }));
  expect(jumpToTime).toHaveBeenLastCalledWith(0);
});

it('windows long transcripts and follows the active cue onto its page', () => {
  const longCues = Array.from({ length: 120 }, (_, index) => ({
    start: index * 2, end: index * 2 + 1, text: `Cue number ${index}`
  }));
  setup(longCues, 170.5);
  const list = screen.getByTestId('subtitle-transcript-list');

  expect(within(list).getAllByRole('listitem')).toHaveLength(40);
  expect(within(list).getByRole('listitem', { current: true })).toHaveAttribute('data-cue-index', '85');
  expect(screen.getByText(/2 \/ 2/)).toHaveTextContent('81–120');
  expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled();
});

it('auto-scrolls only while follow is enabled', () => {
  const { playback } = setup();
  const list = screen.getByTestId('subtitle-transcript-list');
  Object.defineProperty(list, 'clientHeight', { configurable: true, value: 100 });
  Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 1000 });
  const rows = within(list).getAllByRole('listitem');
  Object.defineProperty(rows[1], 'offsetTop', { configurable: true, value: 200 });
  Object.defineProperty(rows[1], 'clientHeight', { configurable: true, value: 40 });

  act(() => {
    playback.setTime(66);
    playback.emit();
  });
  expect(list.scrollTop).toBe(170);

  fireEvent.scroll(list, { target: { scrollTop: 300 } });
  Object.defineProperty(rows[2], 'offsetTop', { configurable: true, value: 400 });
  Object.defineProperty(rows[2], 'clientHeight', { configurable: true, value: 40 });
  act(() => {
    playback.setTime(121);
    playback.emit();
  });
  expect(list.scrollTop).toBe(300);
});

it('opens the existing Chinese/English lookup bubble for a word without seeking', () => {
  const { jumpToTime, onExplain } = setup();
  fireEvent.click(screen.getByRole('button', { name: '查询单词 Hello' }));

  expect(jumpToTime).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /中文解释/ }));
  expect(onExplain).toHaveBeenCalledWith('zh', 'Hello', 0);
});

it('pauses while looking up a word and resumes playback on closing the lookup', () => {
  const { playback } = setup();
  playback.player.paused.mockReturnValue(false);
  fireEvent.click(screen.getByRole('button', { name: '查询单词 Hello' }));
  expect(playback.player.pause).toHaveBeenCalledTimes(1);
  fireEvent.mouseDown(document.body);
  expect(playback.player.play).toHaveBeenCalledTimes(1);
});

it('looks up a selected phrase with the cue start time', () => {
  const { jumpToTime, onExplain } = setup();
  const word = screen.getByRole('button', { name: '查询单词 Hello' });
  const textElement = word.parentElement as HTMLElement;
  const range = {
    commonAncestorContainer: textElement,
    getBoundingClientRect: () => ({ left: 20, bottom: 50 })
  };
  jest.spyOn(window, 'getSelection').mockReturnValue({
    isCollapsed: false,
    rangeCount: 1,
    toString: () => 'Hello world',
    getRangeAt: () => range
  } as unknown as Selection);

  fireEvent.mouseUp(textElement);
  fireEvent.click(screen.getByRole('button', { name: /英文解释/ }));

  expect(onExplain).toHaveBeenCalledWith('en', 'Hello world', 0);
  expect(jumpToTime).not.toHaveBeenCalled();
});

it('resets search, follow and lookup selection when the subtitle source changes', () => {
  const { rerender, onExplain } = setup();
  fireEvent.change(screen.getByRole('textbox', { name: '搜索字幕' }), { target: { value: 'hello' } });
  fireEvent.click(screen.getByRole('button', { name: '查询单词 Hello' }));
  expect(screen.getByRole('button', { name: /中文解释/ })).toBeInTheDocument();

  mockUseVideo.mockReturnValue({
    videoPath: '/v/other.mp4',
    isLoaded: true,
    playerRef: { current: makePlayer(0).player },
    videoRef: { current: { currentTime: 0 } },
    jumpToTime: jest.fn()
  });
  mockUseSubtitles.mockReturnValue({
    subtitles: [{ start: 0, end: 1, text: 'New source' }],
    loading: false,
    error: null,
    selectAndLoadSubtitle: jest.fn(async () => true)
  });
  rerender(<ThemeProvider theme={learningTheme}><SubtitleTranscript onExplain={onExplain} /></ThemeProvider>);

  expect(screen.getByRole('textbox', { name: '搜索字幕' })).toHaveValue('');
  expect(screen.getByRole('button', { name: '跟随中' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByRole('button', { name: /中文解释/ })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '查询单词 source' })).toBeInTheDocument();
});

it('shows useful loading, error and no-subtitle states', () => {
  mockUseVideo.mockReturnValue({
    videoPath: '/v/movie.mp4', isLoaded: true, playerRef: { current: null },
    videoRef: { current: null }, jumpToTime: jest.fn()
  });
  mockUseSubtitles.mockReturnValue({ subtitles: [], loading: true, error: null, selectAndLoadSubtitle: jest.fn() });
  const { rerender } = render(<ThemeProvider theme={learningTheme}><SubtitleTranscript onExplain={jest.fn()} /></ThemeProvider>);
  expect(screen.getByText('字幕加载中…')).toBeInTheDocument();

  mockUseSubtitles.mockReturnValue({ subtitles: [], loading: false, error: '字幕文件损坏', selectAndLoadSubtitle: jest.fn() });
  rerender(<ThemeProvider theme={learningTheme}><SubtitleTranscript onExplain={jest.fn()} /></ThemeProvider>);
  expect(screen.getByRole('alert')).toHaveTextContent('字幕文件损坏');
  expect(screen.getByRole('button', { name: '重新加载字幕' })).toBeInTheDocument();

  mockUseSubtitles.mockReturnValue({ subtitles: [], loading: false, error: null, selectAndLoadSubtitle: jest.fn() });
  rerender(<ThemeProvider theme={learningTheme}><SubtitleTranscript onExplain={jest.fn()} /></ThemeProvider>);
  expect(screen.getByRole('button', { name: '加载字幕' })).toBeInTheDocument();
});
