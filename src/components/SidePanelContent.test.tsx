import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import SidePanelContent from './SidePanelContent';
import type { SentenceStudy } from '../hooks/useSentenceStudy';

jest.mock('../containers/AIContainer', () => () => <div data-testid="ai-tab">解释</div>);
jest.mock('./tabs/SentenceTab', () => () => <div data-testid="sentence-tab">单句</div>);
jest.mock('./tabs/ReviewTab', () => () => <div data-testid="review-tab">复习</div>);
jest.mock('./tabs/StatsTab', () => () => <div data-testid="stats-tab">统计</div>);
jest.mock('./tabs/PlanTab', () => () => <div data-testid="plan-tab">计划</div>);
jest.mock('./tabs/SummaryTab', () => ({
  __esModule: true,
  default: ({ active }: { active?: boolean }) => {
    const React = require('react') as typeof import('react');
    const [count, setCount] = React.useState(0);
    return (
      <div data-testid="summary-tab" data-active={String(Boolean(active))}>
        <button onClick={() => setCount(value => value + 1)}>总结状态 {count}</button>
      </div>
    );
  }
}));

const props = {
  onTabChange: jest.fn(),
  onBackToSubtitle: jest.fn(),
  sentenceStudy: {} as SentenceStudy,
  onCaptureSentence: jest.fn()
};

it('persists only Summary across top-level tabs and keeps its active state in sync', () => {
  const { rerender } = render(<SidePanelContent {...props} panelTab={1} />);
  expect(screen.queryByTestId('summary-tab')).not.toBeInTheDocument();
  expect(screen.getByTestId('review-tab')).toBeVisible();

  rerender(<SidePanelContent {...props} panelTab={4} />);
  const summary = screen.getByTestId('summary-tab');
  expect(summary).toBeVisible();
  expect(summary).toHaveAttribute('data-active', 'true');
  expect(screen.queryByTestId('review-tab')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '总结状态 0' }));

  rerender(<SidePanelContent {...props} panelTab={1} />);
  expect(screen.getByTestId('summary-tab')).toBe(summary);
  expect(summary).not.toBeVisible();
  expect(summary).toHaveAttribute('data-active', 'false');
  expect(screen.getByTestId('review-tab')).toBeVisible();

  rerender(<SidePanelContent {...props} panelTab={4} />);
  expect(screen.getByTestId('summary-tab')).toBe(summary);
  expect(summary).toBeVisible();
  expect(summary).toHaveAttribute('data-active', 'true');
  expect(screen.getByRole('button', { name: '总结状态 1' })).toBeInTheDocument();
});
