import type { PlaybackEvent } from '../types/ipc';

export type PlaybackSource = Pick<PlaybackEvent, 'mediaType' | 'videoId'>;
type Registration = { media: HTMLMediaElement; source: PlaybackSource; played: boolean };

/** One active playback clock, shared by the video and independent audio players. */
export class PlaybackTracker {
  private active: { registration: Registration; startedAt: number; monotonicStart: number } | null = null;

  constructor(
    private readonly emit: (event: PlaybackEvent) => void,
    private readonly wallNow = () => Date.now(),
    private readonly monotonicNow = () => performance.now()
  ) {}

  private record(registration: Registration, startedAt: number, endedAt: number, position: boolean): void {
    const { media, source } = registration;
    const currentPosition = position && source.mediaType === 'video' && Number.isFinite(media.currentTime)
      ? Math.max(0, media.currentTime) : undefined;
    if (startedAt === endedAt && currentPosition === undefined) return;
    this.emit({
      id: typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : `${this.wallNow()}-${Math.random()}`,
      ...source, startedAt, endedAt, currentPosition
    });
  }

  flush(position = true): void {
    const active = this.active;
    if (!active) return;
    const monotonicNow = this.monotonicNow();
    const startedAt = active.startedAt;
    const elapsed = Math.max(0, Math.round(monotonicNow - active.monotonicStart));
    active.startedAt = this.wallNow();
    active.monotonicStart = monotonicNow;
    this.record(active.registration, startedAt, startedAt + elapsed, position);
  }

  private start(registration: Registration): void {
    if (this.active?.registration === registration) return;
    this.flush();
    registration.played = true;
    this.active = { registration, startedAt: this.wallNow(), monotonicStart: this.monotonicNow() };
  }

  private stop(registration: Registration, position = true): void {
    if (this.active?.registration === registration) {
      this.flush(position);
      this.active = null;
    } else if (position && registration.played && registration.source.mediaType === 'video') {
      const now = this.wallNow();
      this.record(registration, now, now, true);
    }
  }

  attach(media: HTMLMediaElement, source: PlaybackSource): () => void {
    const registration: Registration = { media, source, played: false };
    const playing = () => { if (!media.paused && !media.seeking) this.start(registration); };
    const pause = () => this.stop(registration);
    const buffering = () => this.stop(registration, false);
    const seeked = () => {
      if (!media.paused && media.readyState >= 3) this.start(registration);
      else if (registration.played && source.mediaType === 'video') this.stop(registration);
    };
    const events: Array<[string, EventListener]> = [
      ['playing', playing], ['pause', pause], ['ended', pause], ['error', pause],
      ['waiting', buffering], ['seeking', buffering], ['emptied', buffering], ['seeked', seeked]
    ];
    events.forEach(([name, listener]) => media.addEventListener(name, listener));
    if (!media.paused && !media.seeking && media.readyState >= 3) playing();

    return () => {
      events.forEach(([name, listener]) => media.removeEventListener(name, listener));
      this.stop(registration);
    };
  }
}
