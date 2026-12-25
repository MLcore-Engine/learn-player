import React, { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { SentenceStudy } from '../hooks/useSentenceStudy';

const mockUseVideo = jest.fn();
const mockUseExplainFlow = jest.fn();

jest.mock('../contexts/AppContext', () => ({
  useTimeStats: () => ({ totalTime: 0, sessionTime: 0 }),
  useVideo: () => mockUseVideo()
}));
jest.mock('../hooks/useExplainFlow', () => ({ __esModule: true, default: () => mockUseExplainFlow() }));
jest.mock('../hooks/useResizablePanel', () => ({
  __esModule: true,
  default: () => ({ width: 420, isDragging: false, handleDragStart: jest.fn() })
}));
jest.mock('./SidePanelTabs', () => ({ __esModule: true, default: () => null }));
jest.mock('./SidePanelHeader', () => ({
  __esModule: true,
  default: (props: {
    recognitionStartTime?: number | null;
    onRecognize: (payload: unknown) => void;
    onExplain: (lang: 'zh' | 'en', text: string, startTime?: number | null) => void;
  }) => {
    const React = require('react') as typeof import('react');
    return (
      <div>
        <span data-testid="recognition-time">{props.recognitionStartTime ?? 'none'}</span>
        <button onClick={() => props.onRecognize({ status: 'success', text: 'Direct cue', startTime: 12.5 })}>direct-cue</button>
        <button onClick={() => props.onExplain('en', 'word')}>explain-word</button>
      </div>
    );
  }
}));
jest.mock('./SidePanelContent', () => ({
  __esModule: true,
  default: (props: { onExplain: (lang: 'zh' | 'en', text: string, startTime?: number | null) => void }) => {
    const React = require('react') as typeof import('react');
    return <button onClick={() => props.onExplain('zh', 'phrase', 42)}>explain-phrase</button>;
  }
}));

import SidePanel, { type SidePanelHandle } from './SidePanel';

const setup = (subtitleSelection: { text: string; startTime: number; x: number; y: number } | null = null) => {
  const pause = jest.fn();
  const nativePause = jest.fn();
  const handleExplain = jest.fn(async () => undefined);
  const handleOCRRecognize = jest.fn();
  const handleCloseModal = jest.fn();
  const cancelExplain = jest.fn();
  const onTabChange = jest.fn();
  const onClearSubtitleSelection = jest.fn();
  mockUseVideo.mockReturnValue({
    videoPath: '/v/movie.mp4',
    playerRef: { current: { pause } },
    videoRef: { current: { pause: nativePause } }
  });
  mockUseExplainFlow.mockReturnValue({
    explainLoading: false,
    handleCloseModal,
    handleExplain,
    handleOCRRecognize,
    cancelExplain,
    isVideoLoaded: true,
    ocrLoading: false,
    ocrModalOpen: false,
    ocrResult: ''
  });
  render(
    <SidePanel
      hasExternalSubtitles
      panelTab={5}
      onTabChange={onTabChange}
      sentenceStudy={{} as SentenceStudy}
      onCaptureSentence={jest.fn()}
      subtitleSelection={subtitleSelection}
      onClearSubtitleSelection={onClearSubtitleSelection}
    />
  );
  return { pause, nativePause, handleExplain, handleOCRRecognize, cancelExplain, onTabChange, onClearSubtitleSelection };
};

beforeEach(() => {
  jest.clearAllMocks();
});

it('keeps direct cue time and pauses only when a lookup is deliberately requested', () => {
  const { pause, nativePause, handleExplain, handleOCRRecognize, cancelExplain, onTabChange } = setup();

  fireEvent.click(screen.getByRole('button', { name: 'direct-cue' }));
  expect(handleOCRRecognize).toHaveBeenCalledWith('Direct cue');
  expect(screen.getByTestId('recognition-time')).toHaveTextContent('12.5');
  expect(pause).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'explain-word' }));
  expect(pause).toHaveBeenCalledTimes(1);
  expect(nativePause).toHaveBeenCalledTimes(1);
  expect(handleExplain).toHaveBeenCalledWith('en', 'word', 12.5);
  expect(cancelExplain).toHaveBeenCalledTimes(1);
  expect(onTabChange).toHaveBeenCalledWith(0);
});

it('passes transcript phrase text and cue start time through the existing explain flow', () => {
  const { handleExplain, pause } = setup();
  fireEvent.click(screen.getByRole('button', { name: 'explain-phrase' }));
  expect(handleExplain).toHaveBeenCalledWith('zh', 'phrase', 42);
  expect(pause).toHaveBeenCalledTimes(1);
});

it('bridges portrait word/sentence lookups with the raw current cue time while hidden', () => {
  const ref = createRef<SidePanelHandle>();
  const pause = jest.fn();
  const handleExplain = jest.fn(async () => undefined);
  mockUseVideo.mockReturnValue({
    videoPath: '/v/movie.mp4',
    playerRef: { current: { pause } },
    videoRef: { current: null }
  });
  mockUseExplainFlow.mockReturnValue({
    explainLoading: false, handleCloseModal: jest.fn(), handleExplain,
    handleOCRRecognize: jest.fn(), cancelExplain: jest.fn(), isVideoLoaded: true,
    ocrLoading: false, ocrModalOpen: false, ocrResult: ''
  });
  render(
    <SidePanel ref={ref} hidden hasExternalSubtitles panelTab={0} onTabChange={jest.fn()}
      sentenceStudy={{} as SentenceStudy} onCaptureSentence={jest.fn()}
      getLiveCue={() => ({ start: 12.5, end: 15, text: 'Hello world\n你好世界' })} />
  );
  expect(document.querySelector('[data-side-panel]')).toHaveStyle({ display: 'none' });
  ref.current?.lookupWord('world');
  expect(handleExplain).toHaveBeenCalledWith('zh', 'world', 12.5);
  ref.current?.explainSentence();
  expect(handleExplain).toHaveBeenLastCalledWith('zh', 'Hello world', 12.5);
});

it('routes selected on-video text through SidePanel without a global event bus', () => {
  const { handleExplain, onClearSubtitleSelection } = setup({ text: 'selected words', startTime: 7, x: 10, y: 20 });
  fireEvent.click(screen.getByRole('button', { name: /英文解释/ }));
  expect(handleExplain).toHaveBeenCalledWith('en', 'selected words', 7);
  expect(onClearSubtitleSelection).toHaveBeenCalledTimes(1);
});
