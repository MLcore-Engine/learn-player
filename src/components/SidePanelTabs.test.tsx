import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import SidePanelTabs, { SENTENCE_TAB, TRANSCRIPT_TAB } from './SidePanelTabs';

it('exposes an accessible transcript tab while preserving the sentence tab', () => {
  const onChange = jest.fn();
  render(<SidePanelTabs panelTab={TRANSCRIPT_TAB} onChange={onChange} />);

  expect(screen.getByRole('tablist', { name: '侧边栏标签页' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: '文稿' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getAllByRole('tab')).toHaveLength(7);

  fireEvent.click(screen.getByRole('tab', { name: '单句' }));
  expect(onChange).toHaveBeenCalledWith(expect.anything(), SENTENCE_TAB);
});
