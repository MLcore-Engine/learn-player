import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import LiveOutput from './LiveOutput';
import { EMPTY_LIVE_SNAPSHOT, type LiveOutputAPI, type LiveSnapshot } from '../../types/live';
import { LIVE_STALE_MS } from '../../utils/livePlayback';

it('keeps the same video and URL across heartbeat updates, but clears expired and private content', () => {
  jest.useFakeTimers();
  const pause = jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  const load = jest.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  let publish: (value: LiveSnapshot | null) => void = () => {};
  const api: LiveOutputAPI = { ready: jest.fn(), onSnapshot: listener => { publish = listener; return () => {}; } };
  try {
    render(<LiveOutput api={api} product />);
    expect(screen.getByText('LEP · 等待主播连接')).toBeVisible();
    const video = screen.getByLabelText('直播视频');
    const snapshot = { ...EMPTY_LIVE_SNAPSHOT, observedAt: Date.now(),
      mediaUrl: 'http://127.0.0.1:8765/live/token/media?revision=test', english: 'Actual subtitle' };
    act(() => publish(snapshot));
    expect(screen.getByText('Actual subtitle')).toBeVisible();
    expect(video).toHaveAttribute('src', snapshot.mediaUrl);
    act(() => { jest.advanceTimersByTime(500); publish({ ...snapshot, observedAt: Date.now(), position: 1 }); });
    expect(screen.getByLabelText('直播视频')).toBe(video);
    expect(video).toHaveAttribute('src', snapshot.mediaUrl);
    act(() => jest.advanceTimersByTime(LIVE_STALE_MS + 250));
    expect(screen.queryByText('Actual subtitle')).not.toBeInTheDocument();
    expect(video).not.toHaveAttribute('src');
    expect(screen.getByText('LEP · 等待主播连接')).toBeVisible();
    act(() => publish({ ...snapshot, observedAt: Date.now() }));
    expect(video).toHaveAttribute('src', snapshot.mediaUrl);
    act(() => publish({ ...snapshot, observedAt: Date.now(), hidden: true, mediaUrl: null, english: '' }));
    expect(screen.getByText('隐私模式 · 演示已暂停')).toBeVisible();
    expect(video).not.toHaveAttribute('src');
    expect(screen.queryByText('Actual subtitle')).not.toBeInTheDocument();
  } finally {
    cleanup(); pause.mockRestore(); load.mockRestore(); jest.useRealTimers();
  }
});


it('recovers a persistent network error only after a slow cooldown while fresh snapshots continue', () => {
  jest.useFakeTimers();
  const pause = jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  const load = jest.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  let publish: (value: LiveSnapshot | null) => void = () => {};
  const api: LiveOutputAPI = { ready: jest.fn(), onSnapshot: listener => { publish = listener; return () => {}; } };
  try {
    render(<LiveOutput api={api} product />);
    const video = screen.getByLabelText('直播视频');
    Object.defineProperty(video, 'error', { configurable: true, value: { code: 2 } });
    const snapshot = { ...EMPTY_LIVE_SNAPSHOT, observedAt: Date.now(),
      mediaUrl: 'http://127.0.0.1:8765/live/token/media?revision=recover', english: 'Live' };
    act(() => publish(snapshot));
    load.mockClear();

    fireEvent.error(video);
    act(() => jest.advanceTimersByTime(500));
    expect(load).toHaveBeenCalledTimes(1);
    fireEvent.error(video);
    act(() => jest.advanceTimersByTime(1000));
    expect(load).toHaveBeenCalledTimes(2);
    fireEvent.error(video);
    load.mockClear();

    for (let second = 0; second < 10; second += 1) {
      act(() => {
        jest.advanceTimersByTime(1000);
        publish({ ...snapshot, observedAt: Date.now(), position: second });
      });
    }
    expect(load).toHaveBeenCalledTimes(1);
  } finally {
    cleanup(); pause.mockRestore(); load.mockRestore(); jest.useRealTimers();
  }
});
