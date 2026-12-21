import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

jest.mock('../contexts/AppContext', () => ({ useAI: () => ({ selectedText: '' }) }));
jest.mock('../containers/OCRContainer', () => ({ __esModule: true, default: () => null }));
jest.mock('./TranscribeButton', () => ({ __esModule: true, default: () => null }));
jest.mock('./TimeStats', () => ({ __esModule: true, default: () => null }));
jest.mock('./OCRResultModal', () => ({
  __esModule: true,
  default: (props: { result: string; onExplain: (lang: 'zh' | 'en', text: string, startTime?: number | null) => void }) => {
    const React = require('react') as typeof import('react');
    return <button onClick={() => props.onExplain('zh', props.result)}>explain-result</button>;
  }
}));

import SidePanelHeader from './SidePanelHeader';

it('shows the extracted cue time and forwards it when explaining a result word', () => {
  const onExplain = jest.fn();
  render(
    <SidePanelHeader
      explainLoading={false}
      hasExternalSubtitles
      isVideoLoaded
      ocrLoading={false}
      ocrModalOpen
      ocrResult="cue text"
      recognitionStartTime={12.5}
      onCloseModal={jest.fn()}
      onExplain={onExplain}
      onRecognize={jest.fn()}
      timeStatsProps={{ totalTime: 0, sessionTime: 0 }}
    />
  );

  expect(screen.getByRole('status')).toHaveTextContent('字幕时间 00:12');
  fireEvent.click(screen.getByRole('button', { name: 'explain-result' }));
  expect(onExplain).toHaveBeenCalledWith('zh', 'cue text', 12.5);
});
