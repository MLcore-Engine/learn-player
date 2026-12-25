import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { DEFAULT_LIVE_SETTINGS, DEFAULT_LIVE_STATE, type LiveState } from '../../types/live';
import LiveControls from './LiveControls';

function state(overrides: Partial<LiveState> = {}): LiveState {
  return {
    ...DEFAULT_LIVE_STATE,
    ...overrides,
    settings: { ...DEFAULT_LIVE_SETTINGS, ...overrides.settings }
  };
}

function setup(initial = state()) {
  const onModeChange = jest.fn();
  const onOutputChange = jest.fn();
  const onSettingsChange = jest.fn();
  const view = render(<LiveControls
    state={initial}
    onModeChange={onModeChange}
    onOutputChange={onOutputChange}
    onSettingsChange={onSettingsChange}
  />);
  return { ...view, onModeChange, onOutputChange, onSettingsChange };
}

describe('LiveControls', () => {
  it('offers a compact portrait toggle and a separate output action on desktop', () => {
    const { onModeChange, onOutputChange } = setup(state({ outputOpen: true }));
    fireEvent.click(screen.getByRole('button', { name: '切换到竖屏直播' }));
    expect(onModeChange).toHaveBeenCalledWith('portrait');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    const output = screen.getByRole('button', { name: '关闭直播输出' });
    expect(output).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(output);
    expect(onOutputChange).toHaveBeenCalledWith(false);
  });

  it('opens an accessible portrait options popover with a visible return-to-desktop action', () => {
    const { onModeChange } = setup(state({ mode: 'portrait' }));
    const trigger = screen.getByRole('button', { name: '竖屏直播选项' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('dialog', { name: '竖屏直播选项' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: '安全边距' })).toHaveFocus();
    expect(screen.getByRole('button', { name: '返回桌面' })).toBeVisible();
    expect(screen.getByRole('button', { name: '打开直播输出' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '返回桌面' }));
    expect(onModeChange).toHaveBeenCalledWith('desktop');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('emits partial settings for safe area, translation, stats, camera reservation, and privacy', () => {
    const { onSettingsChange } = setup(state({ mode: 'portrait' }));
    fireEvent.click(screen.getByRole('button', { name: '竖屏直播选项' }));
    const cases = [
      ['安全边距', 'safeMargins'],
      ['显示翻译', 'showTranslation'],
      ['显示统计', 'showStats'],
      ['预留摄像头位置', 'reserveCamera'],
      ['隐私模式', 'privacy']
    ] as const;
    cases.forEach(([label, key], index) => {
      const control = screen.getByRole('switch', { name: label });
      const before = control.getAttribute('aria-checked') === 'true';
      fireEvent.click(control);
      expect(onSettingsChange).toHaveBeenNthCalledWith(index + 1, { [key]: !before });
    });
    expect(screen.getByRole('switch', { name: '预留摄像头位置' })).toHaveTextContent('不访问摄像头');
  });

  it('closes on Escape, restores trigger focus, and closes on an outside pointer press', () => {
    setup(state({ mode: 'portrait' }));
    const trigger = screen.getByRole('button', { name: '竖屏直播选项' });
    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('disables host actions while busy and announces the transition', () => {
    const { rerender, onModeChange, onOutputChange, onSettingsChange } = setup(state({ mode: 'portrait' }));
    fireEvent.click(screen.getByRole('button', { name: '竖屏直播选项' }));
    rerender(<LiveControls
      state={state({ mode: 'portrait' })}
      busy
      onModeChange={onModeChange}
      onOutputChange={onOutputChange}
      onSettingsChange={onSettingsChange}
    />);
    expect(screen.getByRole('status')).toHaveTextContent('正在切换…');
    expect(screen.getByRole('button', { name: '竖屏直播选项' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '打开直播输出' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '返回桌面' })).toBeDisabled();
    screen.getAllByRole('switch').forEach((control) => expect(control).toBeDisabled());
  });
});

it('offers an explicit entry to the independent live console', () => {
  const onOpenConsole = jest.fn();
  render(<LiveControls
    state={state()}
    onModeChange={jest.fn()}
    onOutputChange={jest.fn()}
    onSettingsChange={jest.fn()}
    onOpenConsole={onOpenConsole}
  />);
  fireEvent.click(screen.getByRole('button', { name: '打开直播控制台' }));
  expect(onOpenConsole).toHaveBeenCalledTimes(1);
});

it('allows the desktop OBS presenter to adjust output settings without switching window modes', () => {
  const { onSettingsChange } = setup(state({ browserOutputOpen: true }));
  expect(screen.getByText('OBS 源已启用')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '直播输出选项' }));
  expect(screen.getByRole('dialog', { name: '直播输出选项' })).toBeVisible();
  expect(screen.queryByRole('button', { name: '返回桌面' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('switch', { name: '显示翻译' }));
  expect(onSettingsChange).toHaveBeenCalledWith({ showTranslation: false });
});
