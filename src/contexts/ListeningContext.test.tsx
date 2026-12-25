import React, { type ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import type Player from 'video.js/dist/types/player';
import { useVideo } from './AppContext';
import { useSubtitles } from './SubtitleContext';
import { ListeningProvider, useListening } from './ListeningContext';
import type { SubtitleCue } from '../hooks/useSubtitle';

jest.mock('./AppContext', () => ({
  useVideo: jest.fn()
}));

jest.mock('./SubtitleContext', () => ({
  useSubtitles: jest.fn()
}));

const mockedUseVideo = useVideo as jest.MockedFunction<typeof useVideo>;
const mockedUseSubtitles = useSubtitles as jest.MockedFunction<typeof useSubtitles>;

const cues: SubtitleCue[] = [
  { start: 0, end: 2, text: 'first' },
  { start: 5, end: 7, text: 'second' }
];

function createFakePlayer(initialTime = 0) {
  let time = initialTime;
  const handlers = new Map<string, Set<() => void>>();
  const fake = {
    currentTime: jest.fn((seconds?: number): number => {
      if (seconds !== undefined) time = seconds;
      return time;
    }),
    pause: jest.fn(),
    play: jest.fn(),
    on: jest.fn((event: string, handler: () => void): void => {
      const eventHandlers = handlers.get(event) ?? new Set<() => void>();
      eventHandlers.add(handler);
      handlers.set(event, eventHandlers);
    }),
    off: jest.fn((event: string, handler: () => void): void => {
      handlers.get(event)?.delete(handler);
    }),
    emit: (event: string): void => {
      handlers.get(event)?.forEach((handler) => handler());
    },
    setTime: (seconds: number): void => {
      time = seconds;
    },
    getTime: (): number => time
  };
  return fake;
}

type FakePlayer = ReturnType<typeof createFakePlayer>;

let fakePlayer: FakePlayer;
let playerRef: { current: Player | null };
let mockVideoPath: string | null;

const wrapper = ({ children }: { children: ReactNode }) => (
  <ListeningProvider>{children}</ListeningProvider>
);

function advance(ms = 50): void {
  act(() => {
    jest.advanceTimersByTime(ms);
  });
}

describe('ListeningContext', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    fakePlayer = createFakePlayer();
    playerRef = { current: fakePlayer as unknown as Player };
    mockVideoPath = '/video-a.mp4';
    mockedUseVideo.mockReturnValue({
      playerRef,
      videoPath: mockVideoPath,
      videoRef: { current: null },
      jumpToTime: jest.fn()
    } as unknown as ReturnType<typeof useVideo>);
    mockedUseSubtitles.mockReturnValue({
      subtitles: cues,
      rawSubtitles: cues,
      loading: false,
      error: null,
      selectAndLoadSubtitle: jest.fn(async () => true),
      loadSubtitle: jest.fn(),
      languageMode: 'english',
      setLanguageMode: jest.fn()
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('starts with looping and auto-pause disabled', () => {
    const { result } = renderHook(() => useListening(), { wrapper });
    expect(result.current).toMatchObject({
      mode: 'off',
      aPoint: null,
      bPoint: null,
      autoPause: false,
      loopCount: 0,
      loopsDone: 0,
      segment: null,
      activeCue: null
    });
  });

  it('sets A, ignores illegal B values, and starts a valid A/B loop', () => {
    const { result } = renderHook(() => useListening(), { wrapper });

    fakePlayer.setTime(10);
    act(() => result.current.setAPoint());
    expect(result.current.aPoint).toBe(10);

    fakePlayer.setTime(10.1);
    act(() => result.current.setBPoint());
    expect(result.current.bPoint).toBeNull();
    expect(result.current.mode).toBe('off');
    expect(fakePlayer.play).not.toHaveBeenCalled();

    fakePlayer.setTime(10.2);
    act(() => result.current.setBPoint());
    expect(result.current).toMatchObject({
      mode: 'ab',
      aPoint: 10,
      bPoint: 10.2,
      loopsDone: 0,
      segment: { start: 10, end: 10.2 }
    });
    expect(fakePlayer.currentTime).toHaveBeenLastCalledWith(10);
    expect(fakePlayer.play).toHaveBeenCalledTimes(1);
  });

  it('clears an existing B point when a new A point is at or after it', () => {
    const { result } = renderHook(() => useListening(), { wrapper });
    act(() => result.current.playSegment(2, 5));

    fakePlayer.setTime(6);
    act(() => result.current.setAPoint());
    expect(result.current.aPoint).toBe(6);
    expect(result.current.bPoint).toBeNull();
  });

  it('restarts A/B playback at either boundary and exits at the loop limit', () => {
    const { result } = renderHook(() => useListening(), { wrapper });
    act(() => result.current.playSegment(10, 12));

    fakePlayer.setTime(11.99);
    advance();
    expect(fakePlayer.currentTime).toHaveBeenLastCalledWith(10);
    expect(result.current.loopsDone).toBe(1);

    fakePlayer.setTime(9.74);
    advance();
    expect(fakePlayer.currentTime).toHaveBeenLastCalledWith(10);
    expect(result.current.loopsDone).toBe(2);

    act(() => result.current.cycleLoopCount());
    for (let index = 0; index < 3; index += 1) {
      fakePlayer.setTime(11.99);
      advance();
    }

    expect(result.current.mode).toBe('off');
    expect(result.current.loopsDone).toBe(3);
    expect(result.current.aPoint).toBe(10);
    expect(result.current.bPoint).toBe(12);
    expect(fakePlayer.getTime()).toBe(11.99);
  });

  it('toggles sentence looping, jumps to the cue, and picks the next cue in a gap', () => {
    const { result } = renderHook(() => useListening(), { wrapper });

    fakePlayer.setTime(1);
    act(() => result.current.toggleSentenceLoop());
    expect(result.current).toMatchObject({
      mode: 'sentence',
      loopsDone: 0,
      segment: { start: 0, end: 2 }
    });
    expect(result.current.segment).toBe(cues[0]);
    expect(fakePlayer.currentTime).toHaveBeenLastCalledWith(0);
    expect(fakePlayer.play).toHaveBeenCalledTimes(1);

    act(() => result.current.toggleSentenceLoop());
    expect(result.current.mode).toBe('off');

    fakePlayer.setTime(3);
    act(() => result.current.toggleSentenceLoop());
    expect(result.current.segment).toBe(cues[1]);
    expect(fakePlayer.currentTime).toHaveBeenLastCalledWith(5);

    act(() => result.current.toggleSentenceLoop());
    fakePlayer.setTime(20);
    act(() => result.current.toggleSentenceLoop());
    expect(result.current.mode).toBe('off');
  });

  it('restarts sentence loops on end/backward seeks and exits at the limit', () => {
    const { result } = renderHook(() => useListening(), { wrapper });
    fakePlayer.setTime(1);
    act(() => result.current.toggleSentenceLoop());
    act(() => result.current.cycleLoopCount());

    fakePlayer.setTime(1.99);
    advance();
    expect(result.current.loopsDone).toBe(1);
    expect(fakePlayer.currentTime).toHaveBeenLastCalledWith(0);

    fakePlayer.setTime(-0.31);
    advance();
    expect(result.current.loopsDone).toBe(1);
    expect(fakePlayer.currentTime).toHaveBeenLastCalledWith(0);

    fakePlayer.setTime(1.99);
    advance();
    fakePlayer.setTime(1.99);
    advance();
    expect(result.current.mode).toBe('off');
    expect(result.current.loopsDone).toBe(3);
    expect(fakePlayer.getTime()).toBe(1.99);
  });

  it('auto-pauses each ending cue once and rearms after the player play event', () => {
    const { result } = renderHook(() => useListening(), { wrapper });
    act(() => result.current.toggleAutoPause());

    fakePlayer.setTime(1.99);
    advance();
    expect(fakePlayer.pause).toHaveBeenCalledTimes(1);
    expect(result.current.activeCue).toBe(cues[0]);

    advance(100);
    expect(fakePlayer.pause).toHaveBeenCalledTimes(1);

    act(() => fakePlayer.emit('play'));
    fakePlayer.setTime(6.99);
    advance();
    expect(fakePlayer.pause).toHaveBeenCalledTimes(2);
    expect(result.current.activeCue).toBe(cues[1]);
    expect(result.current.mode).toBe('off');
  });

  it('still auto-pauses when a timer tick skips the pre-end window', () => {
    const { result } = renderHook(() => useListening(), { wrapper });
    fakePlayer.setTime(0);
    act(() => result.current.toggleAutoPause());
    advance();

    fakePlayer.setTime(2.01);
    advance();
    expect(fakePlayer.pause).toHaveBeenCalledTimes(1);
    expect(result.current.activeCue).toBeNull();
  });

  it('plays a segment once without entering loop mode', () => {
    const { result } = renderHook(() => useListening(), { wrapper });
    act(() => result.current.playSegment(4, 6, { loop: false }));

    expect(fakePlayer.currentTime).toHaveBeenCalledWith(4);
    expect(fakePlayer.play).toHaveBeenCalledTimes(1);
    expect(result.current.mode).toBe('off');
    expect(result.current.aPoint).toBeNull();
    expect(result.current.bPoint).toBeNull();
  });

  it('exits all controls without moving the playhead', () => {
    const { result } = renderHook(() => useListening(), { wrapper });
    act(() => result.current.playSegment(1, 4));
    act(() => result.current.toggleAutoPause());
    fakePlayer.setTime(3);
    const callsBeforeExit = fakePlayer.currentTime.mock.calls.length;

    act(() => result.current.exitAll());
    expect(result.current).toMatchObject({
      mode: 'off',
      aPoint: null,
      bPoint: null,
      autoPause: false
    });
    expect(fakePlayer.currentTime).toHaveBeenCalledTimes(callsBeforeExit);
    expect(fakePlayer.getTime()).toBe(3);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('cycles 0 → 3 → 5 → 0 and resets completed loops', () => {
    const { result } = renderHook(() => useListening(), { wrapper });
    act(() => result.current.playSegment(0, 1));
    fakePlayer.setTime(0.99);
    advance();
    expect(result.current.loopsDone).toBe(1);

    act(() => result.current.cycleLoopCount());
    expect(result.current.loopCount).toBe(3);
    expect(result.current.loopsDone).toBe(0);
    act(() => result.current.cycleLoopCount());
    expect(result.current.loopCount).toBe(5);
    act(() => result.current.cycleLoopCount());
    expect(result.current.loopCount).toBe(0);
  });

  it('clears the timer and play listener on unmount', () => {
    const { result, unmount } = renderHook(() => useListening(), { wrapper });
    act(() => result.current.toggleAutoPause());
    expect(jest.getTimerCount()).toBe(1);
    const playHandler = fakePlayer.on.mock.calls.find(([event]) => event === 'play')?.[1];
    expect(playHandler).toBeDefined();

    unmount();
    expect(jest.getTimerCount()).toBe(0);
    expect(fakePlayer.off).toHaveBeenCalledWith('play', playHandler);
  });

  it('resets A/B loop, sentence loop, auto-pause and loop limits when the video changes', () => {
    const { result, rerender } = renderHook(() => useListening(), { wrapper });
    act(() => result.current.playSegment(0, 2));
    act(() => result.current.cycleLoopCount());
    act(() => result.current.toggleAutoPause());
    fakePlayer.setTime(1.99);
    advance();
    expect(result.current.mode).toBe('ab');
    expect(result.current.aPoint).toBe(0);
    expect(result.current.loopCount).toBe(3);

    mockVideoPath = '/video-b.mp4';
    mockedUseVideo.mockReturnValue({
      playerRef,
      videoPath: mockVideoPath,
      videoRef: { current: null },
      jumpToTime: jest.fn()
    } as unknown as ReturnType<typeof useVideo>);
    rerender();

    expect(result.current).toMatchObject({
      mode: 'off',
      aPoint: null,
      bPoint: null,
      autoPause: false,
      loopCount: 0,
      loopsDone: 0,
      segment: null,
      activeCue: null
    });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('is safe when no player is available', () => {
    playerRef.current = null;
    const { result } = renderHook(() => useListening(), { wrapper });

    expect(() => {
      act(() => {
        result.current.setAPoint();
        result.current.setBPoint();
        result.current.toggleSentenceLoop();
        result.current.playSegment(0, 2);
        result.current.toggleAutoPause();
      });
      advance(100);
      act(() => result.current.exitAll());
    }).not.toThrow();

    expect(result.current.aPoint).toBeNull();
    expect(result.current.bPoint).toBeNull();
    expect(result.current.mode).toBe('off');
    expect(result.current.autoPause).toBe(false);
  });

  it('does not rerender on timer ticks while the active cue is unchanged', () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useListening();
    }, { wrapper });

    fakePlayer.setTime(1);
    act(() => result.current.toggleAutoPause());
    advance();
    const rendersAfterToggle = renders;
    advance(200);
    expect(renders).toBe(rendersAfterToggle);

    fakePlayer.setTime(3);
    advance();
    expect(renders).toBe(rendersAfterToggle + 1);
    expect(result.current.activeCue).toBeNull();
  });
});
