import type { LiveSnapshot } from '../types/live';

export const LIVE_STALE_MS = 3000;
const HARD_DRIFT_SECONDS = 1.1;
const SEEK_COOLDOWN_MS = 1600;
const DEADBAND_SECONDS = 0.05;
const MAX_RATE_CORRECTION = 0.25;
const RATE_GAIN = 0.75;

interface SyncState {
  source: string | null;
  seekRevision?: number;
  observedAt: number;
  lastSeek: number;
  playingRequested: boolean;
  playRequestId: number;
  hardSeeks: number;
  drift: number;
}
const states = new WeakMap<HTMLVideoElement, SyncState>();

function cancelPlayRequest(state: SyncState): void {
  if (!state.playingRequested) return;
  state.playRequestId++;
  state.playingRequested = false;
}

function requestPlay(video: HTMLVideoElement, state: SyncState): void {
  if (state.playingRequested) return;
  state.playingRequested = true;
  const requestId = ++state.playRequestId;
  const release = () => {
    if (state.playRequestId === requestId) state.playingRequested = false;
  };
  try {
    const pending = video.play();
    if (pending && typeof pending.then === 'function') {
      // Attach both handlers immediately so a rejected autoplay promise is
      // consumed and the next snapshot can retry without an unhandled error.
      void pending.then(release, release);
    } else {
      release();
    }
  } catch {
    release();
  }
}

/** Estimate the presenter position using the timestamp from the same device. */
export function liveTargetPosition(snapshot: LiveSnapshot, now = Date.now()): number {
  // Extrapolate for the whole freshness window. If prediction stops earlier
  // than the stale timeout, a playing audience clock overtakes the clamped
  // target and gets seeked backwards before the connection is declared dead.
  const elapsedMs = snapshot.playing ? Math.max(0, Math.min(LIVE_STALE_MS, now - snapshot.observedAt)) : 0;
  const rate = Number.isFinite(snapshot.rate) && snapshot.rate > 0 ? snapshot.rate : 1;
  const position = Math.max(0, snapshot.position + (elapsedMs / 1000) * rate);
  return snapshot.duration > 0 ? Math.min(position, snapshot.duration) : position;
}

/** The audience player is a silent mirror. Seek only for real discontinuities
 * or sustained large drift; chasing the clock during an in-flight seek
 * repeatedly invalidates the decoder's buffer. */
export function syncLivePlayback(video: HTMLVideoElement, snapshot: LiveSnapshot, now = Date.now()): void {
  let state = states.get(video);
  if (!state) {
    state = {
      source: null, observedAt: -1, lastSeek: -Infinity, playingRequested: false,
      playRequestId: 0, hardSeeks: 0, drift: 0
    };
    states.set(video, state);
  }
  video.muted = true;

  const hasPublicSource = Boolean(snapshot.mediaUrl && !snapshot.hidden && !snapshot.settings.privacy);
  const validClock = Number.isFinite(snapshot.observedAt) && snapshot.observedAt > 0 && Number.isFinite(now);
  if (!hasPublicSource || !validClock || now - snapshot.observedAt >= LIVE_STALE_MS) {
    cancelPlayRequest(state);
    if (!video.paused) video.pause();
    if (!hasPublicSource || video.readyState < 1) {
      state.source = null;
      state.seekRevision = undefined;
      state.observedAt = -1;
    }
    return;
  }

  if (!snapshot.playing) {
    cancelPlayRequest(state);
    if (!video.paused) video.pause();
  }
  if (video.readyState < 1 || (video.currentSrc && video.currentSrc !== snapshot.mediaUrl)) return;
  const changedSource = state.source !== snapshot.mediaUrl;
  const explicitSeek = snapshot.seekRevision !== undefined && state.seekRevision !== snapshot.seekRevision;
  const freshSnapshot = snapshot.observedAt !== state.observedAt;
  const target = liveTargetPosition(snapshot, now);
  const delta = target - video.currentTime;
  state.drift = delta;
  if (video.seeking) return; // retain pending revision until seeked

  const threshold = !snapshot.playing || explicitSeek ? 0.08 : changedSource ? 0.18 : HARD_DRIFT_SECONDS;
  // While snapshots are missing, keep advancing with the predicted clock and
  // correct drift through playbackRate. A playing clock only hard-seeks on a
  // fresh observation, so an outage can never jump the picture backwards.
  const shouldSeek = (freshSnapshot || changedSource || explicitSeek || !snapshot.playing) &&
    Math.abs(delta) > threshold;
  const maySeek = changedSource || explicitSeek || !snapshot.playing ||
    (freshSnapshot && video.readyState >= 3 && !video.paused && now - state.lastSeek >= SEEK_COOLDOWN_MS);
  const appliedSeek = shouldSeek && maySeek;
  if (appliedSeek) {
    try {
      video.currentTime = target;
      state.lastSeek = now;
      state.hardSeeks++;
    } catch { return; }
  }
  state.source = snapshot.mediaUrl;
  state.seekRevision = snapshot.seekRevision;
  state.observedAt = snapshot.observedAt;

  // Smooth drift with a bounded proportional adjustment measured in media
  // seconds, so catch-up time does not vary with the presenter's playback
  // rate. Never speed up a buffering player or one that just hard-seeked.
  const correction = snapshot.playing && !appliedSeek && video.readyState >= 3 && Math.abs(delta) > DEADBAND_SECONDS
    ? Math.max(-MAX_RATE_CORRECTION, Math.min(MAX_RATE_CORRECTION, delta * RATE_GAIN)) : 0;
  const baseRate = Number.isFinite(snapshot.rate) && snapshot.rate > 0 ? snapshot.rate : 1;
  const rate = Math.max(0.25, Math.min(4, baseRate + correction));
  if (Math.abs(video.playbackRate - rate) > 0.015) video.playbackRate = rate;
  if (snapshot.playing && video.paused) requestPlay(video, state);
}

/** Local diagnostic counters; contains no paths, tokens or learning content. */
export function getLivePlaybackDiagnostics(video: HTMLVideoElement) {
  const state = states.get(video);
  const quality = video.getVideoPlaybackQuality?.();
  let bufferAhead = 0;
  for (let i = 0; i < video.buffered.length; i++) {
    if (video.buffered.start(i) <= video.currentTime && video.buffered.end(i) >= video.currentTime) {
      bufferAhead = video.buffered.end(i) - video.currentTime;
      break;
    }
  }
  const bounds = video.getBoundingClientRect();
  const scale = Math.min(bounds.width / (video.videoWidth || 1), bounds.height / (video.videoHeight || 1));
  return {
    driftMs: Math.round((state?.drift ?? 0) * 1000),
    hardSeeks: state?.hardSeeks ?? 0,
    bufferedSeconds: Math.round(bufferAhead * 100) / 100,
    decodedWidth: video.videoWidth, decodedHeight: video.videoHeight,
    renderedWidth: video.videoWidth ? Math.round(video.videoWidth * scale * window.devicePixelRatio) : 0,
    renderedHeight: video.videoHeight ? Math.round(video.videoHeight * scale * window.devicePixelRatio) : 0,
    totalFrames: quality?.totalVideoFrames ?? null,
    droppedFrames: quality?.droppedVideoFrames ?? null,
    readyState: video.readyState
  };
}
