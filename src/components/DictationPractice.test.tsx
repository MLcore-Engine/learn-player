import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import DictationPractice from './DictationPractice';
import type { DictationGradedAttempt } from './DictationPractice';

afterEach(() => {
  jest.restoreAllMocks();
});

describe('DictationPractice', () => {
  it('hides the transcript, grades offline and exposes an accessible missing-word result', () => {
    const referenceText = 'I should have told you about it.';
    const rawAnswer = '  I should told you about it.  ';
    const onGradedAttempt = jest.fn();
    let now = 1000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const { container } = render(
      <DictationPractice referenceText={referenceText} clipId="clip-1" replayCount={2} onGradedAttempt={onGradedAttempt} />
    );

    expect(screen.queryByText(referenceText)).not.toBeInTheDocument();
    expect(container.querySelector('audio')).toBeNull();
    expect(screen.getByText('离线判分 · 重听 2 次')).toBeInTheDocument();
    const input = screen.getByRole('textbox', { name: '听写答案' });
    expect(input).toHaveValue('');

    fireEvent.change(input, { target: { value: rawAnswer } });
    now = 4500;
    fireEvent.click(screen.getByRole('button', { name: '提交判分' }));

    expect(onGradedAttempt).toHaveBeenCalledTimes(1);
    const attempt = onGradedAttempt.mock.calls[0][0] as DictationGradedAttempt;
    expect(attempt).toMatchObject({
      answerText: rawAnswer,
      referenceText,
      clipId: 'clip-1',
      accuracy: 85.7,
      correctCount: 6,
      referenceCount: 7,
      answerTokenCount: 6,
      missingCount: 1,
      substitutedCount: 0,
      extraCount: 0,
      editDistance: 1,
      attemptKind: 'first',
      attemptNumber: 1,
      elapsedMs: 3500,
      replayCount: 2,
      diff: expect.any(Array)
    });
    expect(screen.getByRole('region', { name: '听写结果' })).toBeInTheDocument();
    expect(screen.getByTestId('dictation-score')).toHaveTextContent('85.7%');
    expect(screen.getByText('正确 6/7')).toBeInTheDocument();
    expect(screen.getByText(referenceText)).toBeInTheDocument();
    expect(screen.getByLabelText('漏词：have')).toBeInTheDocument();
    expect(screen.getByText('首次作答 · 用时 3.5 秒')).toBeInTheDocument();
  });

  it('keeps first-pass analytics and reports a later submission as a retry', () => {
    const referenceText = 'I should have told you about it.';
    const onGradedAttempt = jest.fn();
    let now = 1000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const { rerender } = render(
      <DictationPractice referenceText={referenceText} replayCount={1} onGradedAttempt={onGradedAttempt} />
    );

    fireEvent.change(screen.getByRole('textbox', { name: '听写答案' }), {
      target: { value: 'I should told you about it.' }
    });
    now = 4000;
    fireEvent.click(screen.getByRole('button', { name: '提交判分' }));
    expect(onGradedAttempt.mock.calls[0][0]).toMatchObject({ attemptKind: 'first', attemptNumber: 1, elapsedMs: 3000 });

    now = 5000;
    fireEvent.click(screen.getByRole('button', { name: '重新听写' }));
    expect(screen.getByRole('textbox', { name: '听写答案' })).toHaveValue('');
    expect(screen.queryByText(referenceText)).not.toBeInTheDocument();

    // Replay updates from the parent must not discard the new draft.
    rerender(<DictationPractice referenceText={referenceText} replayCount={3} onGradedAttempt={onGradedAttempt} />);
    expect(screen.getByText('离线判分 · 重听 3 次')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: '听写答案' }), { target: { value: referenceText } });
    now = 7000;
    fireEvent.click(screen.getByRole('button', { name: '提交判分' }));

    expect(onGradedAttempt).toHaveBeenCalledTimes(2);
    expect(onGradedAttempt.mock.calls[0][0]).toMatchObject({ attemptKind: 'first', attemptNumber: 1, accuracy: 85.7 });
    expect(onGradedAttempt.mock.calls[1][0]).toMatchObject({
      attemptKind: 'retry',
      attemptNumber: 2,
      accuracy: 100,
      elapsedMs: 2000,
      replayCount: 3
    });
    expect(screen.getByTestId('dictation-score')).toHaveTextContent('100.0%');
    expect(screen.getByText('重试作答 · 用时 2.0 秒')).toBeInTheDocument();
  });

  it('reveals without grading and treats a submission after reveal as a retry', () => {
    const referenceText = 'Hello world.';
    const onGradedAttempt = jest.fn();
    render(<DictationPractice referenceText={referenceText} onGradedAttempt={onGradedAttempt} />);

    fireEvent.click(screen.getByRole('button', { name: '显示原文' }));
    expect(screen.getByText(referenceText)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '听写答案' })).toBeDisabled();
    expect(onGradedAttempt).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '重新听写' }));
    expect(screen.queryByText(referenceText)).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: '听写答案' }), { target: { value: referenceText } });
    fireEvent.click(screen.getByRole('button', { name: '提交判分' }));

    expect(onGradedAttempt).toHaveBeenCalledTimes(1);
    expect(onGradedAttempt.mock.calls[0][0]).toMatchObject({ attemptKind: 'retry', attemptNumber: 1, accuracy: 100 });
    expect(screen.getByText(/重试作答/)).toBeInTheDocument();
  });

  it('resets drafts and results when reference text or clip identity changes', () => {
    const { rerender } = render(
      <DictationPractice referenceText="First sentence." clipId="clip-a" />
    );
    fireEvent.change(screen.getByRole('textbox', { name: '听写答案' }), { target: { value: 'old draft' } });
    fireEvent.click(screen.getByRole('button', { name: '提交判分' }));
    expect(screen.getByRole('region', { name: '听写结果' })).toBeInTheDocument();

    rerender(<DictationPractice referenceText="Second sentence." clipId="clip-a" />);
    expect(screen.getByRole('textbox', { name: '听写答案' })).toHaveValue('');
    expect(screen.queryByRole('region', { name: '听写结果' })).not.toBeInTheDocument();
    expect(screen.queryByText('Second sentence.')).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: '听写答案' }), { target: { value: 'second draft' } });
    rerender(<DictationPractice referenceText="Second sentence." clipId="clip-b" />);
    expect(screen.getByRole('textbox', { name: '听写答案' })).toHaveValue('');
    expect(screen.queryByRole('region', { name: '听写结果' })).not.toBeInTheDocument();
    expect(screen.queryByText('Second sentence.')).not.toBeInTheDocument();
  });

  it('supports Ctrl/Command+Enter without submitting on plain Enter, Space or S', () => {
    const onGradedAttempt = jest.fn();
    render(<DictationPractice referenceText="Hello world." onGradedAttempt={onGradedAttempt} />);
    const input = screen.getByRole('textbox', { name: '听写答案' });
    fireEvent.change(input, { target: { value: 'Hello world.' } });

    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: ' ' });
    fireEvent.keyDown(input, { key: 's' });
    expect(onGradedAttempt).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(onGradedAttempt).toHaveBeenCalledTimes(1);
  });

  it('shows extra words in the result and penalizes their score', () => {
    const onGradedAttempt = jest.fn();
    render(<DictationPractice referenceText="I know it." onGradedAttempt={onGradedAttempt} />);
    fireEvent.change(screen.getByRole('textbox', { name: '听写答案' }), {
      target: { value: 'I really know it.' }
    });
    fireEvent.click(screen.getByRole('button', { name: '提交判分' }));

    expect(screen.getByTestId('dictation-score')).toHaveTextContent('66.7%');
    expect(screen.getByLabelText('多词：really')).toBeInTheDocument();
    expect(screen.getByText('多词 1')).toBeInTheDocument();
  });

  it('displays an expanded contraction once using its original surface word', () => {
    render(<DictationPractice referenceText="Don't go." />);
    fireEvent.change(screen.getByRole('textbox', { name: '听写答案' }), {
      target: { value: 'Do not go.' }
    });
    fireEvent.click(screen.getByRole('button', { name: '提交判分' }));

    expect(screen.getByTestId('dictation-score')).toHaveTextContent('100.0%');
    expect(screen.getByLabelText("正确：Don't")).toHaveAttribute('title', '你的答案：Do not');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('handles an empty reference without exposing an answer box', () => {
    render(<DictationPractice referenceText="   " />);
    expect(screen.getByRole('alert')).toHaveTextContent('暂无可听写的句子');
    expect(screen.queryByRole('textbox', { name: '听写答案' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '提交判分' })).not.toBeInTheDocument();
  });

  it('disables composing controls while the parent is busy', () => {
    render(<DictationPractice referenceText="Hello world." disabled />);
    expect(screen.getByRole('textbox', { name: '听写答案' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '提交判分' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '显示原文' })).toBeDisabled();
  });
});
