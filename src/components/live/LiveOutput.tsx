import React, { useCallback, useEffect, useRef, useState } from 'react';
import LiveStage from './LiveStage';
import ProductLiveStage from './ProductLiveStage';
import { EMPTY_LIVE_SNAPSHOT, type LiveOutputAPI, type LiveSnapshot } from '../../types/live';
import { livePresentationKey } from '../../utils/liveSnapshot';
import { getLivePlaybackDiagnostics, LIVE_STALE_MS, syncLivePlayback } from '../../utils/livePlayback';

const MEDIA_RECOVERY_COOLDOWN_MS = 8000;

const LiveOutput: React.FC<{ api: LiveOutputAPI; product?: boolean }> = ({ api, product = false }) => {
  const [snapshot, setSnapshot] = useState<LiveSnapshot | null>(null);
  const [stale, setStale] = useState(false);
  const [mediaError, setMediaError] = useState(false);
  const retryRef = useRef({ attempts: 0, timer: 0 });
  const mediaErrorRef = useRef(false);
  const lastRecoveryAtRef = useRef(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const snapshotRef = useRef(snapshot);
  const presentationKeyRef = useRef('');
  const statusRef = useRef<HTMLDivElement | null>(null);
  const debugRef = useRef<HTMLPreElement | null>(null);
  const debug = product && new URLSearchParams(window.location.search).get('debug') === '1';

  const sync = useCallback(() => {
    const video = videoRef.current;
    const current = snapshotRef.current;
    const now = Date.now();
    const expired = Boolean(current && now - current.observedAt >= LIVE_STALE_MS);
    const freshPublicMedia = Boolean(current && !expired && !current.hidden && !current.settings.privacy && current.mediaUrl);
    setStale(expired);
    if (video) {
      syncLivePlayback(video, current ?? EMPTY_LIVE_SNAPSHOT);
      // Network errors can outlast the short immediate retry budget. Keep a
      // slow, bounded recovery probe while a fresh public snapshot is still
      // arriving; decoder/codec errors are never reloaded in a loop.
      if (freshPublicMedia && mediaErrorRef.current && video.error?.code === 2
        && retryRef.current.attempts >= 2 && !retryRef.current.timer
        && now - lastRecoveryAtRef.current >= MEDIA_RECOVERY_COOLDOWN_MS) {
        lastRecoveryAtRef.current = now;
        video.load();
      }
    }
  }, []);

  useEffect(() => {
    document.title = 'LEP · 直播输出';
    const video = videoRef.current;
    const unsubscribe = api.onSnapshot(next => {
      snapshotRef.current = next;
      const key = livePresentationKey(next);
      if (key !== presentationKeyRef.current) {
        presentationKeyRef.current = key;
        setSnapshot(next);
      }
      sync();
    });
    api.ready();
    const timer = window.setInterval(sync, 250);
    // Diagnostics are available to local DevTools and smoke tests, not
    // painted into the OBS scene unless explicitly enabled with ?debug=1.
    const metricsTimer = window.setInterval(() => {
      if (video && statusRef.current) {
        const metrics = getLivePlaybackDiagnostics(video);
        statusRef.current.dataset.liveDiagnostics = JSON.stringify(metrics);
        if (debugRef.current) debugRef.current.textContent = [
          'LEP 本机诊断 · 请勿用于正式推流',
          `解码 ${metrics.decodedWidth}×${metrics.decodedHeight}  显示 ${metrics.renderedWidth}×${metrics.renderedHeight}`,
          `同步偏差 ${metrics.driftMs} ms  校正跳转 ${metrics.hardSeeks} 次`,
          `缓冲 ${metrics.bufferedSeconds.toFixed(2)} s  ReadyState ${metrics.readyState}`,
          `累计帧 ${metrics.totalFrames ?? '—'}  丢帧 ${metrics.droppedFrames ?? '—'}`,
        ].join('\n');
      }
    }, 1000);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(metricsTimer);
      unsubscribe();
      video?.pause();
    };
  }, [api, sync]);

  useEffect(sync, [snapshot, sync]);
  const hidden = Boolean(snapshot?.hidden || snapshot?.settings.privacy);
  const disconnected = !snapshot || stale;
  const src = !hidden && !disconnected ? snapshot?.mediaUrl ?? undefined : undefined;
  useEffect(() => {
    mediaErrorRef.current = false;
    lastRecoveryAtRef.current = 0;
    setMediaError(false);
    const retry = retryRef.current;
    retry.attempts = 0;
    const video = videoRef.current;
    if (!src && video) {
      video.pause();
      video.load();
    }
    return () => {
      window.clearTimeout(retry.timer);
      retry.timer = 0;
    };
  }, [src]);

  const handleMediaError = () => {
    const video = videoRef.current;
    if (!src || !video) return;
    mediaErrorRef.current = true;
    lastRecoveryAtRef.current = Date.now();
    setMediaError(true);
    // A network error can leave HTMLMediaElement permanently in an error
    // state even after the proxy reconnects. Retry only network failures,
    // with a strict limit; unsupported codecs must not reload in a loop.
    const retry = retryRef.current;
    if (video.error?.code !== 2 || retry.attempts >= 2 || retry.timer) return;
    const delay = 500 * 2 ** retry.attempts++;
    retry.timer = window.setTimeout(() => {
      retry.timer = 0;
      lastRecoveryAtRef.current = Date.now();
      const latest = snapshotRef.current;
      if (latest?.mediaUrl === src && !latest.hidden && !latest.settings.privacy && Date.now() - latest.observedAt < LIVE_STALE_MS) video.load();
    }, delay);
  };

  // The stale path discards all public content, not just the video frame.
  const displayed = disconnected ? { ...EMPTY_LIVE_SNAPSHOT, hidden: true } : snapshot!;
  const Stage = product ? ProductLiveStage : LiveStage;
  return (
    <div ref={statusRef} data-live-output style={{ height: '100vh', width: '100vw', overflow: 'hidden', background: '#0d171b', position: 'relative' }}>
      {!product && <div aria-hidden="true" style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 20, zIndex: 20, WebkitAppRegion: 'drag' } as React.CSSProperties} />}
      <Stage snapshot={displayed} video={
        <video
          aria-label="直播视频"
          ref={videoRef}
          src={src}
          muted
          playsInline
          preload="auto"
          crossOrigin="anonymous"
          onLoadedMetadata={sync}
          onCanPlay={() => { mediaErrorRef.current = false; retryRef.current.attempts = 0; setMediaError(false); sync(); }}
          onSeeked={sync}
          onError={handleMediaError}
          onPlaying={() => { mediaErrorRef.current = false; setMediaError(false); retryRef.current.attempts = 0; }}
          style={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain', visibility: hidden || disconnected ? 'hidden' : 'visible' }}
        />
      } />
      {disconnected && <div className="live-output__connection" role="status">LEP · 等待主播连接</div>}
      {debug && !disconnected && !hidden && <pre className="live-output__debug" ref={debugRef} />}
      {!disconnected && !hidden && mediaError && <div className="live-output__media-error" role="status">视频暂时无法播放，请检查源视频格式或刷新直播源</div>}
    </div>
  );
};

export default LiveOutput;
