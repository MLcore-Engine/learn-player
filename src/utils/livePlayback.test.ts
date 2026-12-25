import { EMPTY_LIVE_SNAPSHOT } from '../types/live';
import { getLivePlaybackDiagnostics, LIVE_STALE_MS, liveTargetPosition, syncLivePlayback } from './livePlayback';

const playing = { ...EMPTY_LIVE_SNAPSHOT, mediaUrl: 'http://127.0.0.1:6459/video?token=example', observedAt: 1000, position: 12, duration: 90, playing: true };

const makeVideo = (currentTime = 10, paused = true) => {
  const state = { paused };
  return {
    muted: false,
    readyState: 4,
    currentTime,
    get paused() { return state.paused; },
    playbackRate: 1,
    seeking: false,
    currentSrc: playing.mediaUrl ?? '',
    buffered: { length: 0, start: jest.fn(), end: jest.fn() },
    videoWidth: 1920,
    videoHeight: 1080,
    getBoundingClientRect: () => ({ width: 1920, height: 1080 }),
    getVideoPlaybackQuality: () => ({ totalVideoFrames: 100, droppedVideoFrames: 1 }),
    play: jest.fn(async () => { state.paused = false; }),
    pause: jest.fn(() => { state.paused = true; })
  } as unknown as HTMLVideoElement;
};

it('estimates a fresh playback position through the stale window and clamps to duration', () => {
  expect(liveTargetPosition(playing, 1250)).toBe(12.25);
  expect(liveTargetPosition({ ...playing, position: 89.9 }, 1500)).toBe(90);
  expect(liveTargetPosition({ ...playing, playing: false }, 2000)).toBe(12);
  expect(liveTargetPosition(playing, 1000 + LIVE_STALE_MS)).toBe(15);
  expect(liveTargetPosition(playing, 1000 + LIVE_STALE_MS + 1000)).toBe(15);
});

it('mirrors seeks and playback without generating sound', () => {
  const video = makeVideo();
  syncLivePlayback(video, playing, 1000);
  expect(video.muted).toBe(true);
  expect(video.currentTime).toBe(12);
  expect(video.play).toHaveBeenCalledTimes(1);
});

it('avoids seeking for small clock drift', () => {
  const video = makeVideo(11.9, false);
  syncLivePlayback(video, playing, 1000);
  expect(video.currentTime).toBe(11.9);
  expect(video.play).not.toHaveBeenCalled();
});

it('pauses the output for hidden, privacy or stale host state', () => {
  for (const snapshot of [
    { ...playing, hidden: true },
    { ...playing, settings: { ...playing.settings, privacy: true } },
    { ...playing, observedAt: 0 }
  ]) {
    const video = makeVideo(12, false);
    syncLivePlayback(video, snapshot, 3000);
    expect(video.pause).toHaveBeenCalledTimes(1);
    expect(video.play).not.toHaveBeenCalled();
  }
});

it('pauses for a paused host snapshot and mirrors its fixed position', () => {
  const video = makeVideo(12.5, false);
  syncLivePlayback(video, { ...playing, playing: false, position: 12 }, 1500);
  expect(video.paused).toBe(true);
  expect(video.currentTime).toBe(12);
  expect(video.playbackRate).toBe(1);
  expect(video.play).not.toHaveBeenCalled();
});

it('does not repeatedly seek while buffering or settling after an initial seek', () => {
  const video = makeVideo(12, false);
  syncLivePlayback(video, { ...playing, seekRevision: 1 }, 1000);
  video.currentTime = 10;
  Object.defineProperty(video, 'seeking', { value: true, configurable: true });
  syncLivePlayback(video, { ...playing, seekRevision: 2, position: 20 }, 1100);
  expect(video.currentTime).toBe(10);
  Object.defineProperty(video, 'seeking', { value: false, configurable: true });
  syncLivePlayback(video, { ...playing, seekRevision: 2, position: 20 }, 1100);
  expect(video.currentTime).toBeCloseTo(20.1);
  video.currentTime = 18;
  syncLivePlayback(video, { ...playing, seekRevision: 2, position: 20 }, 1300);
  expect(video.currentTime).toBe(18);
  expect(getLivePlaybackDiagnostics(video).hardSeeks).toBe(1);
  Object.defineProperty(video, 'readyState', { value: 2, configurable: true });
  syncLivePlayback(video, { ...playing, observedAt: 3000, seekRevision: 2, position: 20 }, 3000);
  expect(video.currentTime).toBe(18);
  expect(getLivePlaybackDiagnostics(video).hardSeeks).toBe(1);
});

it('corrects moderate ordinary drift by speed rather than seeking and handles an explicit small seek', () => {
  const video = makeVideo(12, false);
  syncLivePlayback(video, { ...playing, seekRevision: 1 }, 1000);
  video.currentTime = 11.6;
  syncLivePlayback(video, { ...playing, seekRevision: 1 }, 1000);
  expect(video.currentTime).toBe(11.6);
  expect(video.playbackRate).toBeGreaterThan(1);
  syncLivePlayback(video, { ...playing, seekRevision: 2, position: 11.9 }, 1000);
  expect(video.currentTime).toBe(11.9);
});

it('smoothly converges an 800ms drift within four seconds without hard seeking', () => {
  const video = makeVideo(11.75, false);
  let now = 750;
  let hostPosition = 11.75;
  const snapshotAt = (position: number, time: number) => ({
    ...playing, position, observedAt: time, seekRevision: 1
  });
  syncLivePlayback(video, snapshotAt(hostPosition, now), now);

  now = 1000;
  hostPosition = 12;
  video.currentTime = 11.2;
  const drift: number[] = [];
  let maxRate = 1;
  for (let step = 0; step <= 16; step++) {
    if (step > 0) {
      now += 250;
      hostPosition += 0.25;
      video.currentTime += 0.25 * video.playbackRate;
    }
    syncLivePlayback(video, snapshotAt(hostPosition, now), now);
    drift.push(Math.round((hostPosition - video.currentTime) * 1000));
    maxRate = Math.max(maxRate, video.playbackRate);
  }

  expect(drift).toEqual([800, 738, 675, 613, 550, 488, 425, 363, 300, 244, 198, 161, 131, 106, 86, 66, 54]);
  expect(drift[14]).toBeLessThan(100);
  expect(drift[16]).toBeLessThan(100);
  expect(drift.every((value, index) => index === 0 || value <= drift[index - 1])).toBe(true);
  expect(maxRate).toBeLessThanOrEqual(1.25);
  expect(getLivePlaybackDiagnostics(video).hardSeeks).toBe(0);
});

it('predicts through the stale deadline and never jumps backward when snapshots stop', () => {
  const video = makeVideo(12, false);
  const snapshot = { ...playing, observedAt: 1000, position: 12, seekRevision: 1 };
  syncLivePlayback(video, snapshot, 1000);
  let previous = video.currentTime;
  for (let now = 1250; now < 1000 + LIVE_STALE_MS; now += 250) {
    video.currentTime += 0.25 * video.playbackRate;
    syncLivePlayback(video, snapshot, now);
    expect(video.currentTime).toBeGreaterThanOrEqual(previous);
    expect(video.pause).not.toHaveBeenCalled();
    previous = video.currentTime;
  }

  video.currentTime += 0.25 * video.playbackRate;
  previous = video.currentTime;
  syncLivePlayback(video, snapshot, 1000 + LIVE_STALE_MS);
  expect(video.currentTime).toBe(previous);
  expect(video.paused).toBe(true);
  expect(video.pause).toHaveBeenCalledTimes(1);
  expect(getLivePlaybackDiagnostics(video).hardSeeks).toBe(0);
});

it('pauses at the stale timeout and resumes playback from a fresh snapshot', () => {
  const video = makeVideo(12, true);
  syncLivePlayback(video, { ...playing, seekRevision: 1 }, 1000);
  expect(video.play).toHaveBeenCalledTimes(1);
  expect(video.paused).toBe(false);

  video.currentTime = 15;
  syncLivePlayback(video, { ...playing, seekRevision: 1 }, 1000 + LIVE_STALE_MS);
  expect(video.paused).toBe(true);
  expect(video.pause).toHaveBeenCalledTimes(1);
  expect(video.currentTime).toBe(15);

  syncLivePlayback(video, { ...playing, observedAt: 5000, position: 15.25, seekRevision: 1 }, 5000);
  expect(video.play).toHaveBeenCalledTimes(2);
  expect(video.paused).toBe(false);
  expect(video.currentTime).toBe(15);
  expect(getLivePlaybackDiagnostics(video).hardSeeks).toBe(0);
});

it('re-aligns and resumes when the video element was unloaded during the stale period', () => {
  const video = makeVideo(12, true);
  syncLivePlayback(video, { ...playing, seekRevision: 1 }, 1000);
  Object.defineProperty(video, 'currentSrc', { value: '', configurable: true, writable: true });
  Object.defineProperty(video, 'readyState', { value: 0, configurable: true });
  video.currentTime = 0;

  syncLivePlayback(video, { ...playing, seekRevision: 1 }, 1000 + LIVE_STALE_MS);
  Object.defineProperty(video, 'currentSrc', { value: playing.mediaUrl!, configurable: true, writable: true });
  Object.defineProperty(video, 'readyState', { value: 1, configurable: true });
  syncLivePlayback(video, { ...playing, observedAt: 5000, position: 15, seekRevision: 1 }, 5000);

  expect(video.currentTime).toBe(15);
  expect(video.play).toHaveBeenCalledTimes(2);
  expect(video.paused).toBe(false);
});

it('does not chase drift while buffering or at low readyState', () => {
  const video = makeVideo(12, false);
  syncLivePlayback(video, { ...playing, seekRevision: 1 }, 1000);
  video.currentTime = 11.2;
  Object.defineProperty(video, 'readyState', { value: 2, configurable: true });
  syncLivePlayback(video, { ...playing, observedAt: 1250, position: 12.25, seekRevision: 1 }, 1250);
  expect(video.currentTime).toBe(11.2);
  expect(video.playbackRate).toBe(1);
  expect(getLivePlaybackDiagnostics(video).hardSeeks).toBe(0);

  Object.defineProperty(video, 'readyState', { value: 3, configurable: true });
  syncLivePlayback(video, { ...playing, observedAt: 1250, position: 12.25, seekRevision: 1 }, 1250);
  expect(video.playbackRate).toBeCloseTo(1.25);
  expect(video.currentTime).toBe(11.2);
});

it('aligns a switched source once and waits until currentSrc matches', () => {
  const video = makeVideo(12, false);
  const setCurrentSrc = (value: string) => {
    Object.defineProperty(video, 'currentSrc', { value, configurable: true, writable: true });
  };
  setCurrentSrc(playing.mediaUrl!);
  syncLivePlayback(video, { ...playing, seekRevision: 1 }, 1000);

  const nextUrl = 'http://127.0.0.1:6459/video?token=next';
  const next = { ...playing, mediaUrl: nextUrl, position: 5, observedAt: 1250, seekRevision: 1 };
  syncLivePlayback(video, next, 1250);
  expect(video.currentTime).toBe(12);
  expect(getLivePlaybackDiagnostics(video).hardSeeks).toBe(0);

  setCurrentSrc(nextUrl);
  video.currentTime = 0;
  syncLivePlayback(video, next, 1250);
  expect(video.currentTime).toBe(5);
  expect(getLivePlaybackDiagnostics(video).hardSeeks).toBe(1);

  video.currentTime = 4.9;
  syncLivePlayback(video, next, 1250);
  expect(video.currentTime).toBe(4.9);
  expect(getLivePlaybackDiagnostics(video).hardSeeks).toBe(1);
});

it('consumes a rejected play promise and retries on a later sync', async () => {
  const video = makeVideo(12, true);
  const play = video.play as jest.Mock;
  play.mockImplementation(() => Promise.reject(new Error('autoplay blocked')));
  syncLivePlayback(video, playing, 1000);
  syncLivePlayback(video, playing, 1000);
  expect(play).toHaveBeenCalledTimes(1);
  expect(video.paused).toBe(true);

  await Promise.resolve();
  await Promise.resolve();
  syncLivePlayback(video, playing, 1250);
  expect(play).toHaveBeenCalledTimes(2);
});

it('keeps the diagnostics shape numeric and free of source or learning content', () => {
  const video = makeVideo(12, false);
  const secretUrl = 'http://127.0.0.1:6459/video?token=secret-token';
  syncLivePlayback(video, { ...playing, mediaUrl: secretUrl, english: 'private subtitle' }, 1000);
  const metrics = getLivePlaybackDiagnostics(video);
  expect(Object.keys(metrics).sort()).toEqual([
    'bufferedSeconds', 'decodedHeight', 'decodedWidth', 'driftMs', 'droppedFrames',
    'hardSeeks', 'readyState', 'renderedHeight', 'renderedWidth', 'totalFrames'
  ].sort());
  const serialized = JSON.stringify(metrics);
  expect(serialized).not.toContain('secret-token');
  expect(serialized).not.toContain('/video');
  expect(serialized).not.toContain('private subtitle');
});
