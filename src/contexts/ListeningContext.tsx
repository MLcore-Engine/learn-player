import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import type Player from 'video.js/dist/types/player';
import { useVideo } from './AppContext';
import { useSubtitles } from './SubtitleContext';
import type { SubtitleCue } from '../hooks/useSubtitle';
import { findSubtitleAtTime } from '../utils/subtitleTiming';
import {
  findNextCue,
  hasReachedLoopLimit,
  isABLoopBoundary,
  isSentenceBackwardSeek,
  isSentenceLoopBoundary,
  nextLoopCount,
  shouldAutoPause,
  MIN_AB_SEGMENT_LENGTH,
  LOOP_END_TOLERANCE
} from '../utils/loopEngine';

export type ListeningMode = 'off' | 'ab' | 'sentence';

export interface ListeningSegment {
  start: number;
  end: number;
}

export interface ListeningState {
  mode: ListeningMode;
  aPoint: number | null;
  bPoint: number | null;
  autoPause: boolean;
  loopCount: number;
  loopsDone: number;
  segment: ListeningSegment | null;
  activeCue: SubtitleCue | null;
}

export interface ListeningActions {
  setAPoint: () => void;
  setBPoint: () => void;
  clearAB: () => void;
  toggleSentenceLoop: () => void;
  toggleAutoPause: () => void;
  cycleLoopCount: () => void;
  playSegment: (start: number, end: number, options?: { loop?: boolean }) => void;
  exitAll: () => void;
}

interface PlayerControls {
  currentTime: (seconds?: number) => number;
  pause: () => void;
  play: () => Promise<void> | void;
  on: (event: string, handler: () => void) => void;
  off: (event: string, handler: () => void) => void;
}

const LISTENING_STATE_KEYS: Array<keyof ListeningState> = [
  'mode',
  'aPoint',
  'bPoint',
  'autoPause',
  'loopCount',
  'loopsDone',
  'segment',
  'activeCue'
];

const INITIAL_STATE: ListeningState = {
  mode: 'off',
  aPoint: null,
  bPoint: null,
  autoPause: false,
  loopCount: 0,
  loopsDone: 0,
  segment: null,
  activeCue: null
};

const ListeningContext = createContext<(ListeningState & ListeningActions) | undefined>(undefined);

function asPlayerControls(player: Player): PlayerControls {
  return player as unknown as PlayerControls;
}

function readPlayerTime(player: Player): number | null {
  try {
    const time = asPlayerControls(player).currentTime();
    return Number.isFinite(time) ? time : null;
  } catch {
    return null;
  }
}

export const ListeningProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { playerRef, videoPath } = useVideo();
  const { subtitles } = useSubtitles();
  const [state, setState] = useState<ListeningState>(INITIAL_STATE);
  const stateRef = useRef<ListeningState>(INITIAL_STATE);
  const subtitlesRef = useRef<SubtitleCue[]>(subtitles);
  const pausedCueRef = useRef<SubtitleCue | null>(null);
  const previousActiveCueRef = useRef<SubtitleCue | null>(null);
  const previousTimeRef = useRef<number | null>(null);
  const boundPlayerRef = useRef<Player | null>(null);
  const previousVideoPathRef = useRef<string | null | undefined>(videoPath);

  subtitlesRef.current = subtitles;

  const updateState = useCallback((patch: Partial<ListeningState>): void => {
    const previous = stateRef.current;
    const next = { ...previous, ...patch };
    if (LISTENING_STATE_KEYS.every((key) => Object.is(previous[key], next[key]))) {
      return;
    }
    stateRef.current = next;
    setState(next);
  }, []);

  // Playback controls belong to one media file. Reset every loop and
  // auto-pause marker synchronously with a source change so an old A/B range
  // can never seek the next video (or pause on an old subtitle cue).
  useEffect(() => {
    if (previousVideoPathRef.current === videoPath) return;
    previousVideoPathRef.current = videoPath;
    pausedCueRef.current = null;
    previousActiveCueRef.current = null;
    previousTimeRef.current = null;
    stateRef.current = INITIAL_STATE;
    setState(INITIAL_STATE);
  }, [videoPath]);

  const handlePlay = useCallback((): void => {
    // A resumed sentence is eligible for auto-pause again, as is the next cue.
    pausedCueRef.current = null;
  }, []);

  const bindPlayer = useCallback((player: Player | null): void => {
    if (boundPlayerRef.current === player) return;

    const previous = boundPlayerRef.current;
    if (previous) {
      try {
        asPlayerControls(previous).off('play', handlePlay);
      } catch {
        // The player may already have been disposed.
      }
    }

    boundPlayerRef.current = player;
    if (player) {
      try {
        asPlayerControls(player).on('play', handlePlay);
      } catch {
        // A partially initialized player is retried on the next timer tick.
        boundPlayerRef.current = null;
      }
    }
  }, [handlePlay]);

  const seek = useCallback((player: Player, seconds: number): void => {
    try {
      asPlayerControls(player).currentTime(seconds);
    } catch {
      // Seeking an unready player must not break the control state.
    }
  }, []);

  const play = useCallback((player: Player): void => {
    try {
      const result = asPlayerControls(player).play();
      if (result && typeof result.catch === 'function') {
        void result.catch(() => undefined);
      }
    } catch {
      // Autoplay rejection is non-fatal; the loop timer remains armed.
    }
  }, []);

  const seekAndPlay = useCallback((seconds: number): void => {
    const player = playerRef.current;
    if (!player) return;
    bindPlayer(player);
    seek(player, seconds);
    play(player);
  }, [bindPlayer, play, playerRef, seek]);

  const tick = useCallback((): void => {
    const player = playerRef.current;
    bindPlayer(player);
    if (!player) return;
    const time = readPlayerTime(player);
    if (time === null) return;

    const current = stateRef.current;
    let mode = current.mode;
    let loopsDone = current.loopsDone;
    let seekTime: number | null = null;

    if (
      mode === 'ab' &&
      current.aPoint !== null &&
      current.bPoint !== null &&
      isABLoopBoundary(time, current.aPoint, current.bPoint)
    ) {
      loopsDone += 1;
      if (hasReachedLoopLimit(loopsDone, current.loopCount)) {
        // Keep A/B points visible, but let playback continue past B.
        mode = 'off';
      } else {
        seekTime = current.aPoint;
      }
    } else if (mode === 'sentence' && current.segment) {
      if (isSentenceLoopBoundary(time, current.segment)) {
        loopsDone += 1;
        if (hasReachedLoopLimit(loopsDone, current.loopCount)) {
          mode = 'off';
        } else {
          seekTime = current.segment.start;
        }
      } else if (isSentenceBackwardSeek(time, current.segment)) {
        seekTime = current.segment.start;
      }
    }

    if (seekTime !== null) seek(player, seekTime);
    const effectiveTime = seekTime ?? time;
    const activeCue = findSubtitleAtTime(subtitlesRef.current, effectiveTime);
    const previousCue = previousActiveCueRef.current;
    const previousTime = previousTimeRef.current;
    let pauseCue: SubtitleCue | null = null;

    if (mode === 'off' && current.autoPause) {
      if (shouldAutoPause(mode, true, activeCue, effectiveTime, pausedCueRef.current)) {
        pauseCue = activeCue;
      } else if (
        activeCue === null &&
        previousCue !== null &&
        previousTime !== null &&
        effectiveTime >= previousTime &&
        previousTime <= previousCue.end + LOOP_END_TOLERANCE &&
        effectiveTime >= previousCue.end - LOOP_END_TOLERANCE &&
        effectiveTime <= previousCue.end + 0.25 &&
        pausedCueRef.current !== previousCue
      ) {
        // A 50ms tick can skip the 20ms pre-end window. Treat that crossing as
        // the same cue ending, without leaving a stale cue to pause again.
        pauseCue = previousCue;
      }
    }

    previousActiveCueRef.current = activeCue;
    previousTimeRef.current = effectiveTime;
    updateState({ mode, loopsDone, activeCue });

    if (pauseCue) {
      pausedCueRef.current = pauseCue;
      try {
        asPlayerControls(player).pause();
      } catch {
        // The marker still prevents a pause retry storm for this cue.
      }
    }
  }, [bindPlayer, playerRef, seek, updateState]);

  useEffect(() => {
    // useVideo's playerRef is mutable; rebinding after renders also handles a
    // replacement player without adding another subscription to VideoContext.
    bindPlayer(playerRef.current);
  });

  useEffect(() => {
    if (state.mode === 'off' && !state.autoPause) return;
    bindPlayer(playerRef.current);
    const timer = setInterval(tick, 50);
    return () => clearInterval(timer);
  }, [bindPlayer, playerRef, state.autoPause, state.mode, tick]);

  useEffect(() => () => {
    if (boundPlayerRef.current) {
      try {
        asPlayerControls(boundPlayerRef.current).off('play', handlePlay);
      } catch {
        // Already disposed.
      }
    }
    boundPlayerRef.current = null;
  }, [handlePlay]);

  const setAPoint = useCallback((): void => {
    const player = playerRef.current;
    if (!player) return;
    const time = readPlayerTime(player);
    if (time === null) return;

    const current = stateRef.current;
    const clearB = current.bPoint !== null && current.bPoint <= time;
    updateState({ aPoint: time, ...(clearB ? { bPoint: null } : {}) });
  }, [playerRef, updateState]);

  const setBPoint = useCallback((): void => {
    const player = playerRef.current;
    if (!player) return;
    const time = readPlayerTime(player);
    if (time === null) return;

    const current = stateRef.current;
    if (current.aPoint === null) return;
    // Treat values such as 10.2 - 10 as the intended 0.2s despite float rounding.
    if (time <= current.aPoint || time - current.aPoint < MIN_AB_SEGMENT_LENGTH - 1e-9) return;

    const segment = { start: current.aPoint, end: time };
    pausedCueRef.current = null;
    updateState({
      mode: 'ab',
      bPoint: time,
      loopsDone: 0,
      segment
    });
    seekAndPlay(segment.start);
  }, [playerRef, seekAndPlay, updateState]);

  const clearAB = useCallback((): void => {
    const current = stateRef.current;
    updateState({
      aPoint: null,
      bPoint: null,
      ...(current.mode === 'ab' ? { mode: 'off' } : {})
    });
  }, [updateState]);

  const toggleSentenceLoop = useCallback((): void => {
    const current = stateRef.current;
    if (current.mode === 'sentence') {
      updateState({ mode: 'off' });
      return;
    }

    const player = playerRef.current;
    if (!player) return;
    const time = readPlayerTime(player);
    if (time === null) return;

    const cues = subtitlesRef.current;
    const cue = findSubtitleAtTime(cues, time) ?? findNextCue(cues, time);
    if (!cue) return;

    pausedCueRef.current = null;
    updateState({
      mode: 'sentence',
      segment: cue,
      loopsDone: 0
    });
    seekAndPlay(cue.start);
  }, [playerRef, seekAndPlay, updateState]);

  const toggleAutoPause = useCallback((): void => {
    const autoPause = !stateRef.current.autoPause;
    if (autoPause) bindPlayer(playerRef.current);
    if (!autoPause) pausedCueRef.current = null;
    updateState({ autoPause });
  }, [bindPlayer, playerRef, updateState]);

  const cycleLoopCount = useCallback((): void => {
    updateState({
      loopCount: nextLoopCount(stateRef.current.loopCount),
      loopsDone: 0
    });
  }, [updateState]);

  const playSegment = useCallback((
    start: number,
    end: number,
    options?: { loop?: boolean }
  ): void => {
    const player = playerRef.current;
    if (!player) return;

    if (options?.loop === false) {
      updateState({ mode: 'off', loopsDone: 0 });
      seekAndPlay(start);
      return;
    }

    const segment = { start, end };
    pausedCueRef.current = null;
    updateState({
      mode: 'ab',
      aPoint: start,
      bPoint: end,
      loopsDone: 0,
      segment
    });
    seekAndPlay(start);
  }, [playerRef, seekAndPlay, updateState]);

  const exitAll = useCallback((): void => {
    pausedCueRef.current = null;
    updateState({
      mode: 'off',
      aPoint: null,
      bPoint: null,
      autoPause: false
    });
  }, [updateState]);

  const actions = useMemo<ListeningActions>(() => ({
    setAPoint,
    setBPoint,
    clearAB,
    toggleSentenceLoop,
    toggleAutoPause,
    cycleLoopCount,
    playSegment,
    exitAll
  }), [
    clearAB,
    cycleLoopCount,
    exitAll,
    playSegment,
    setAPoint,
    setBPoint,
    toggleAutoPause,
    toggleSentenceLoop
  ]);

  const value = useMemo(() => ({ ...state, ...actions }), [actions, state]);

  return <ListeningContext.Provider value={value}>{children}</ListeningContext.Provider>;
};

export const useListening = (): ListeningState & ListeningActions => {
  const context = useContext(ListeningContext);
  if (!context) {
    throw new Error('useListening must be used within a ListeningProvider');
  }
  return context;
};
