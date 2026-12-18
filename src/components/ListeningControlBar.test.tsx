/**
 * ListeningControlBar 测试：渲染、A/B 点、单句/暂停高亮、循环次数、状态文案、
 * 快捷键触发与输入态/卸载规避。
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';

type MockListeningMode = 'off' | 'ab' | 'sentence';

let mockVideoPath: string | null = '/videos/movie.mp4';
let mockIsLoaded = true;

const mockSetAPoint = jest.fn();
const mockSetBPoint = jest.fn();
const mockClearAB = jest.fn();
const mockToggleSentenceLoop = jest.fn();
const mockToggleAutoPause = jest.fn();
const mockCycleLoopCount = jest.fn();
const mockPlaySegment = jest.fn();
const mockExitAll = jest.fn();

let mockListening: {
  mode: MockListeningMode;
  aPoint: number | null;
  bPoint: number | null;
  autoPause: boolean;
  loopCount: number;
  loopsDone: number;
  segment: { start: number; end: number } | null;
  activeCue: { start: number; end: number; text: string } | null;
  setAPoint: () => void;
  setBPoint: () => void;
  clearAB: () => void;
  toggleSentenceLoop: () => void;
  toggleAutoPause: () => void;
  cycleLoopCount: () => void;
  playSegment: (start: number, end: number, options?: { loop?: boolean }) => void;
  exitAll: () => void;
};

let mockSubtitles: Array<{ start: number; end: number; text: string }> = [
  { start: 0, end: 2, text: 'hello' }
];

jest.mock('../contexts/AppContext', () => ({
  useVideo: () => ({ videoPath: mockVideoPath, isLoaded: mockIsLoaded })
}));

jest.mock('../contexts/ListeningContext', () => ({
  __esModule: true,
  useListening: () => mockListening
}));

jest.mock('../contexts/SubtitleContext', () => ({
  __esModule: true,
  useSubtitles: () => ({
    subtitles: mockSubtitles,
    loading: false,
    error: null,
    selectAndLoadSubtitle: jest.fn(),
    loadSubtitle: jest.fn()
  })
}));

import ListeningControlBar, { formatListeningTime } from './ListeningControlBar';

const createListening = (
  overrides: Partial<typeof mockListening> = {}
): typeof mockListening => ({
  mode: 'off',
  aPoint: null,
  bPoint: null,
  autoPause: false,
  loopCount: 0,
  loopsDone: 0,
  segment: null,
  activeCue: null,
  setAPoint: mockSetAPoint,
  setBPoint: mockSetBPoint,
  clearAB: mockClearAB,
  toggleSentenceLoop: mockToggleSentenceLoop,
  toggleAutoPause: mockToggleAutoPause,
  cycleLoopCount: mockCycleLoopCount,
  playSegment: mockPlaySegment,
  exitAll: mockExitAll,
  ...overrides
});

beforeEach(() => {
  jest.clearAllMocks();
  mockVideoPath = '/videos/movie.mp4';
  mockIsLoaded = true;
  mockSubtitles = [{ start: 0, end: 2, text: 'hello' }];
  mockListening = createListening();
});

describe('ListeningControlBar', () => {
  it('默认渲染：按钮齐全、B 点禁用、循环 ∞、显示快捷键提示', () => {
    render(<ListeningControlBar />);

    expect(screen.getByRole('button', { name: '设置 A 点' })).toHaveTextContent('A 点');
    const bButton = screen.getByRole('button', { name: '设置 B 点' });
    expect(bButton).toHaveTextContent('B 点');
    expect(bButton).toBeDisabled();

    expect(screen.getByRole('button', { name: '⟲ 单句' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '⏸ 每句暂停' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '循环 ∞' })).toBeEnabled();

    expect(screen.getByTestId('listening-status')).toHaveTextContent(
      'A/B 设循环点 · S 单句 · D 每句暂停 · Esc 退出'
    );
  });

  it('设置 A/B 点后显示时间，AB 模式状态行显示循环进度', () => {
    mockListening = createListening({
      mode: 'ab',
      aPoint: 12.3,
      bPoint: 15.8,
      loopCount: 3,
      loopsDone: 2
    });
    render(<ListeningControlBar />);

    expect(screen.getByRole('button', { name: /重设 A 点/ })).toHaveTextContent('A 0:12.3');
    expect(screen.getByRole('button', { name: /重设 B 点/ })).toHaveTextContent('B 0:15.8');
    expect(screen.getByRole('button', { name: /重设 B 点/ })).toBeEnabled();
    expect(screen.getByTestId('listening-status')).toHaveTextContent(
      'A 0:12.3 → B 0:15.8 · 已循环 2/3'
    );
  });

  it('AB 模式无限循环时状态行不显示总数', () => {
    mockListening = createListening({
      mode: 'ab',
      aPoint: 12.3,
      bPoint: 15.8,
      loopCount: 0,
      loopsDone: 2
    });
    render(<ListeningControlBar />);

    expect(screen.getByTestId('listening-status')).toHaveTextContent(
      'A 0:12.3 → B 0:15.8 · 已循环 2'
    );
  });

  it('单句模式高亮按钮并显示单句状态行', () => {
    mockListening = createListening({
      mode: 'sentence',
      loopCount: 3,
      loopsDone: 1
    });
    render(<ListeningControlBar />);

    const sentenceButton = screen.getByRole('button', { name: '⟲ 单句' });
    expect(sentenceButton).toHaveAttribute('aria-pressed', 'true');
    expect(sentenceButton).toHaveStyle({ backgroundColor: '#1976d2' });
    expect(screen.getByRole('button', { name: '⏸ 每句暂停' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    expect(screen.getByTestId('listening-status')).toHaveTextContent('单句循环 · 已循环 1/3');
  });

  it('每句暂停开启时高亮对应按钮', () => {
    mockListening = createListening({ autoPause: true });
    render(<ListeningControlBar />);

    const pauseButton = screen.getByRole('button', { name: '⏸ 每句暂停' });
    expect(pauseButton).toHaveAttribute('aria-pressed', 'true');
    expect(pauseButton).toHaveStyle({ backgroundColor: '#1976d2' });
    expect(screen.getByRole('button', { name: '⟲ 单句' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
  });

  it('循环次数显示 ∞ / x3 / x5', () => {
    const { rerender } = render(<ListeningControlBar />);
    expect(screen.getByRole('button', { name: '循环 ∞' })).toBeInTheDocument();

    mockListening = createListening({ loopCount: 3 });
    rerender(<ListeningControlBar />);
    expect(screen.getByRole('button', { name: '循环 x3' })).toBeInTheDocument();

    mockListening = createListening({ loopCount: 5 });
    rerender(<ListeningControlBar />);
    expect(screen.getByRole('button', { name: '循环 x5' })).toBeInTheDocument();
  });

  it('点击按钮触发对应 action', () => {
    mockListening = createListening({ aPoint: 1.5 });
    render(<ListeningControlBar />);

    fireEvent.click(screen.getByRole('button', { name: /重设 A 点/ }));
    expect(mockSetAPoint).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '设置 B 点' }));
    expect(mockSetBPoint).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '⟲ 单句' }));
    expect(mockToggleSentenceLoop).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '⏸ 每句暂停' }));
    expect(mockToggleAutoPause).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '循环 ∞' }));
    expect(mockCycleLoopCount).toHaveBeenCalledTimes(1);
  });

  it('未设 A 点时 B 点按钮禁用且点击不触发', () => {
    render(<ListeningControlBar />);

    const bButton = screen.getByRole('button', { name: '设置 B 点' });
    expect(bButton).toBeDisabled();
    fireEvent.click(bButton);
    expect(mockSetBPoint).not.toHaveBeenCalled();
  });

  it('快捷键 A/B/S/D/Esc 触发对应 action 且不调用 preventDefault', () => {
    mockListening = createListening({ aPoint: 1 });
    render(<ListeningControlBar />);

    const keyDown = (key: string): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      window.dispatchEvent(event);
      return event;
    };

    expect(keyDown('a').defaultPrevented).toBe(false);
    expect(mockSetAPoint).toHaveBeenCalledTimes(1);

    keyDown('B');
    expect(mockSetBPoint).toHaveBeenCalledTimes(1);

    keyDown('s');
    expect(mockToggleSentenceLoop).toHaveBeenCalledTimes(1);

    keyDown('D');
    expect(mockToggleAutoPause).toHaveBeenCalledTimes(1);

    keyDown('Escape');
    expect(mockExitAll).toHaveBeenCalledTimes(1);
  });

  it('输入框聚焦时不触发快捷键', () => {
    render(
      <div>
        <input aria-label="注释输入框" />
        <textarea aria-label="文本域" />
        <div contentEditable suppressContentEditableWarning data-testid="editable">
          编辑区
        </div>
        <ListeningControlBar />
      </div>
    );

    const input = screen.getByLabelText('注释输入框');
    input.focus();
    fireEvent.keyDown(input, { key: 'a' });
    expect(mockSetAPoint).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByLabelText('文本域'), { key: 's' });
    expect(mockToggleSentenceLoop).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByTestId('editable'), { key: 'd' });
    expect(mockToggleAutoPause).not.toHaveBeenCalled();
  });

  it('卸载后不再响应快捷键', () => {
    const { unmount } = render(<ListeningControlBar />);
    unmount();

    fireEvent.keyDown(window, { key: 'a' });
    fireEvent.keyDown(window, { key: 's' });
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(mockSetAPoint).not.toHaveBeenCalled();
    expect(mockToggleSentenceLoop).not.toHaveBeenCalled();
    expect(mockExitAll).not.toHaveBeenCalled();
  });

  it('无视频或未加载完成时整条禁用且快捷键不触发', () => {
    mockVideoPath = null;
    render(<ListeningControlBar />);

    const buttons = screen.getAllByRole('button');
    buttons.forEach((button) => expect(button).toBeDisabled());
    expect(screen.getByTestId('listening-status')).toHaveTextContent(
      'A/B 设循环点 · S 单句 · D 每句暂停 · Esc 退出'
    );

    fireEvent.keyDown(window, { key: 'a' });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(mockSetAPoint).not.toHaveBeenCalled();
    expect(mockExitAll).not.toHaveBeenCalled();
  });

  it('formatListeningTime 格式化分钟与一位小数', () => {
    expect(formatListeningTime(12.3)).toBe('0:12.3');
    expect(formatListeningTime(5.2)).toBe('0:05.2');
    expect(formatListeningTime(75.45)).toBe('1:15.5');
    expect(formatListeningTime(-1)).toBe('0:00.0');
  });
});
