import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { LiveMode } from './types/live';
import App from './App';

let mockMode: LiveMode = 'desktop';
let mockVideoPath: string | null = null;
let mockVideoMounts = 0;
let mockPanelMounts = 0;
const mockSetMode = jest.fn(async (mode: LiveMode) => { mockMode = mode; });
const mockSetSettings = jest.fn(async () => {});
const mockSetBrowserOutputOpen = jest.fn(async () => {});
const mockUseSubtitles = jest.fn(() => ({ rawSubtitles: [{ start: 1, end: 3, text: 'Hello\n你好' }] }));

jest.mock('./providers', () => {
  const React = require('react') as typeof import('react');
  const Pass = ({ children }: { children: React.ReactNode }) => <>{children}</>;
  return { AppProviders: Pass, VideoProviders: Pass, AIProviders: Pass };
});
jest.mock('./hooks/useApiKey', () => ({
  useApiKey: () => ({
    apiKey: '', modelUrl: '', showInput: false, status: '', configSource: {},
    setApiKey: jest.fn(), setModelUrl: jest.fn(), setShowInput: jest.fn(),
    saveApiKey: jest.fn(), fetchApiKey: jest.fn()
  })
}));
jest.mock('./hooks/useElectronIPC', () => ({ useElectronIPC: () => ({ selectVideo: jest.fn() }) }));
jest.mock('./hooks/useSentenceStudy', () => ({
  useSentenceStudy: () => ({ busy: false, capture: jest.fn() })
}));
jest.mock('./hooks/useListeningShortcuts', () => ({ useListeningShortcuts: jest.fn() }));
jest.mock('./hooks/useLiveMode', () => {
  const { DEFAULT_LIVE_STATE } = require('./types/live') as typeof import('./types/live');
  return {
    __esModule: true,
    default: () => ({
      state: { ...DEFAULT_LIVE_STATE, mode: mockMode },
      available: true,
      setMode: mockSetMode,
      setSettings: mockSetSettings,
      setOutputOpen: jest.fn(),
      setBrowserOutputOpen: mockSetBrowserOutputOpen
    })
  };
});
jest.mock('./hooks/useLiveSnapshot', () => {
  const { EMPTY_LIVE_SNAPSHOT } = require('./types/live') as typeof import('./types/live');
  return {
    __esModule: true,
    default: () => EMPTY_LIVE_SNAPSHOT
  };
});
jest.mock('./contexts/SubtitleContext', () => ({ useSubtitles: () => mockUseSubtitles() }));
jest.mock('./contexts/ListeningContext', () => ({
  useListening: () => ({ mode: 'off', loopCount: 0, loopsDone: 0, autoPause: false })
}));
jest.mock('./contexts/AppContext', () => ({
  useVideo: () => ({ playerRef: { current: null }, videoRef: { current: null }, videoPath: mockVideoPath }),
  useAI: () => ({ loading: false })
}));
jest.mock('./containers/VideoContainer', () => {
  const React = require('react') as typeof import('react');
  return {
    __esModule: true,
    default: () => {
      React.useEffect(() => { mockVideoMounts++; }, []);
      return <div data-testid="video-container" />;
    }
  };
});
jest.mock('./components/SidePanel', () => {
  const React = require('react') as typeof import('react');
  return {
    __esModule: true,
    default: React.forwardRef((_props: unknown, _ref: unknown) => {
      React.useEffect(() => { mockPanelMounts++; }, []);
      return <div data-testid="side-panel" />;
    })
  };
});
jest.mock('./components/ApiKeySettings', () => {
  const React = require('react') as typeof import('react');
  return {
    __esModule: true,
    default: () => <div data-testid="credential-modal" />
  };
});
jest.mock('./components/live/LiveStage', () => {
  const React = require('react') as typeof import('react');
  return {
    __esModule: true,
    default: (props: { active: boolean; video: React.ReactNode; snapshot: { showcase?: { feature?: string } } }) => (
      <div data-testid="live-stage" data-active={String(props.active)} data-feature={props.snapshot.showcase?.feature}>{props.video}</div>
    )
  };
});

beforeEach(() => {
  mockMode = 'desktop';
  mockVideoPath = null;
  mockVideoMounts = 0;
  mockPanelMounts = 0;
  jest.clearAllMocks();
  mockUseSubtitles.mockReturnValue({ rawSubtitles: [{ start: 1, end: 3, text: 'Hello\n你好' }] });
  mockSetMode.mockImplementation(async mode => { mockMode = mode; });
});

it('switches both ways without unmounting the actual player or sidebar', () => {
  const { rerender } = render(<App />);
  const player = screen.getByTestId('video-container');
  const panel = screen.getByTestId('side-panel');
  expect(screen.getByTestId('live-stage')).toHaveAttribute('data-active', 'false');
  expect(screen.getByTestId('credential-modal')).toBeInTheDocument();

  mockMode = 'portrait';
  rerender(<App />);
  expect(screen.getByTestId('video-container')).toBe(player);
  expect(screen.getByTestId('side-panel')).toBe(panel);
  expect(screen.getByTestId('live-stage')).toHaveAttribute('data-active', 'true');
  expect(screen.queryByTestId('credential-modal')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '竖屏直播选项' })).toBeInTheDocument();
  expect(mockVideoMounts).toBe(1);
  expect(mockPanelMounts).toBe(1);

  mockMode = 'desktop';
  rerender(<App />);
  expect(screen.getByTestId('video-container')).toBe(player);
  expect(screen.getByTestId('side-panel')).toBe(panel);
  expect(mockVideoMounts).toBe(1);
  expect(mockPanelMounts).toBe(1);
  expect(screen.getByTestId('credential-modal')).toBeInTheDocument();
});

it('opens the live console, selects audience features and controls the OBS source', () => {
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: '打开直播控制台' }));
  const dialog = screen.getByRole('dialog', { name: '直播控制台' });
  expect(dialog).toBeInTheDocument();

  fireEvent.click(within(dialog).getByRole('button', { name: /间隔复习/ }));
  expect(screen.getByTestId('live-stage')).toHaveAttribute('data-feature', 'review');

  fireEvent.click(within(dialog).getByRole('button', { name: /返回自动轮播/ }));
  expect(screen.getByTestId('live-stage')).toHaveAttribute('data-feature', 'overview');

  fireEvent.click(within(dialog).getByRole('button', { name: /安全画中画/ }));
  expect(mockSetSettings).toHaveBeenCalledWith({ cameraLayout: 'pip' });

  fireEvent.click(within(dialog).getByRole('button', { name: '启动浏览器源' }));
  expect(mockSetBrowserOutputOpen).toHaveBeenCalledWith(true);

  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: '直播控制台' })).not.toBeInTheDocument();
});

it('clears the selected audience feature when switching videos', () => {
  const { rerender } = render(<App />);
  fireEvent.click(screen.getByRole('button', { name: '打开直播控制台' }));
  fireEvent.click(screen.getByRole('button', { name: /学习计划/ }));
  expect(screen.getByTestId('live-stage')).toHaveAttribute('data-feature', 'plan');

  mockVideoPath = '/next-video.mp4';
  rerender(<App />);
  expect(screen.getByTestId('live-stage')).toHaveAttribute('data-feature', 'overview');
  expect(screen.queryByRole('dialog', { name: '直播控制台' })).not.toBeInTheDocument();
});

it('provides a desktop compact-mode toggle', () => {
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: '切换到竖屏直播' }));
  expect(mockSetMode).toHaveBeenCalledWith('portrait');
});
