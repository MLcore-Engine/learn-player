import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import LiveConsole, { type LiveConsoleProps } from './LiveConsole';

function setup(overrides: Partial<LiveConsoleProps> = {}) {
  const props: LiveConsoleProps = {
    feature: 'overview',
    onFeatureChange: jest.fn(),
    cameraLayout: 'off',
    onCameraLayoutChange: jest.fn(),
    ...overrides
  };
  const view = render(<LiveConsole {...props} />);
  return { ...view, ...props };
}

describe('LiveConsole', () => {
  it('shows automatic tour status and lets the host choose a concrete feature', () => {
    const { onFeatureChange } = setup({ currentAutoFeature: 'review', tourSeconds: 8 });
    expect(screen.getByRole('region', { name: '直播控制台' })).toHaveAttribute('data-mode', 'auto');
    expect(screen.getByRole('status')).toHaveTextContent('自动轮播中 · 当前展示 间隔复习 · 每 8 秒切换');
    expect(screen.getByRole('button', { name: /自动轮播中/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: /返回自动轮播/ })).not.toBeInTheDocument();

    const featureGroup = screen.getByRole('group', { name: '观众展示功能' });
    expect(within(featureGroup).getAllByRole('button')).toHaveLength(7);
    fireEvent.click(within(featureGroup).getByRole('button', { name: /单句精听/ }));
    expect(onFeatureChange).toHaveBeenCalledWith('sentence');
  });

  it('shows the locked manual feature and returns to automatic rotation explicitly', () => {
    const { onFeatureChange } = setup({ feature: 'plan' });
    expect(screen.getByRole('region', { name: '直播控制台' })).toHaveAttribute('data-mode', 'manual');
    expect(screen.getByRole('status')).toHaveTextContent('主播已锁定 · 学习计划');
    expect(screen.getByRole('button', { name: /学习计划/ })).toHaveAttribute('aria-pressed', 'true');

    const back = screen.getByRole('button', { name: /返回自动轮播/ });
    expect(back).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(back);
    expect(onFeatureChange).toHaveBeenCalledWith('overview');
  });

  it('starts, stops and copies the capability-scoped OBS browser source URL', async () => {
    const onBrowserOutputChange = jest.fn();
    const writeText = jest.fn().mockResolvedValue(undefined);
    const oldClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      const url = `http://127.0.0.1:8765/live/${'a'.repeat(64)}/`;
      const props = {
        feature: 'overview' as const,
        onFeatureChange: jest.fn(),
        cameraLayout: 'off' as const,
        onCameraLayoutChange: jest.fn(),
        browserOutputOpen: false,
        browserOutputUrl: null,
        onBrowserOutputChange
      };
      const { rerender } = render(<LiveConsole {...props} />);
      fireEvent.click(screen.getByRole('button', { name: '启动浏览器源' }));
      expect(onBrowserOutputChange).toHaveBeenCalledWith(true);

      rerender(<LiveConsole {...props} browserOutputOpen browserOutputUrl={url} />);
      expect(screen.getByText('浏览器源已启动')).toBeVisible();
      expect(screen.getByTitle(url)).toHaveTextContent(url);
      fireEvent.click(screen.getByRole('button', { name: '复制 OBS 地址' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(url));
      await waitFor(() => expect(screen.getByText(/已复制，可粘贴到 OBS 浏览器源/)).toBeVisible());
      fireEvent.click(screen.getByRole('button', { name: '停止浏览器源' }));
      expect(onBrowserOutputChange).toHaveBeenLastCalledWith(false);
    } finally {
      if (oldClipboard) Object.defineProperty(navigator, 'clipboard', oldClipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('lets the host choose a safe camera layout without accessing a camera', () => {
    const { onCameraLayoutChange, rerender, onFeatureChange } = setup({ cameraLayout: 'off' });
    const group = screen.getByRole('group', { name: '摄像头布局' });
    expect(within(group).getByRole('button', { name: /关闭/ })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(group).getByRole('button', { name: /安全画中画/ }));
    expect(onCameraLayoutChange).toHaveBeenCalledWith('pip');

    rerender(<LiveConsole
      feature="overview"
      onFeatureChange={onFeatureChange}
      cameraLayout="pip"
      onCameraLayoutChange={onCameraLayoutChange}
    />);
    expect(within(screen.getByRole('group', { name: '摄像头布局' })).getByRole('button', { name: /安全画中画/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('无摄像头访问，仅提供安全画面位置')).toBeVisible();
  });

  it('can bridge to the existing LiveControls options and disables actions while busy', () => {
    const onOpenControls = jest.fn();
    const { rerender, onFeatureChange, onCameraLayoutChange } = setup({ onOpenControls });
    fireEvent.click(screen.getByRole('button', { name: '更多直播选项' }));
    expect(onOpenControls).toHaveBeenCalledTimes(1);

    rerender(<LiveConsole
      feature="overview"
      onFeatureChange={onFeatureChange}
      cameraLayout="off"
      onCameraLayoutChange={onCameraLayoutChange}
      busy
      onOpenControls={onOpenControls}
    />);
    expect(screen.getByRole('status')).toHaveTextContent('正在切换…');
    expect(screen.getByRole('region', { name: '直播控制台' })).toHaveAttribute('aria-busy', 'true');
    screen.getAllByRole('button').forEach(button => expect(button).toBeDisabled());
  });
});
