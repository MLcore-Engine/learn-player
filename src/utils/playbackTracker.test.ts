import { PlaybackTracker } from './playbackTracker';
import type { PlaybackEvent } from '../types/ipc';

class Media extends EventTarget {
  paused = true;
  seeking = false;
  readyState = 4;
  currentTime = 0;

  playing() { this.paused = false; this.dispatchEvent(new Event('playing')); }
  pause() { this.paused = true; this.dispatchEvent(new Event('pause')); }
}

describe('PlaybackTracker', () => {
  let clock = 1_000_000;
  let events: PlaybackEvent[];
  let tracker: PlaybackTracker;
  const advance = (seconds: number) => { clock += seconds * 1000; };
  const seconds = () => events.reduce((sum, event) => sum + (event.endedAt - event.startedAt) / 1000, 0);

  beforeEach(() => {
    clock = 1_000_000;
    events = [];
    tracker = new PlaybackTracker(event => events.push(event), () => clock, () => clock);
  });

  it('settles three short playback sessions, excludes paused time and saves real positions', () => {
    const video = new Media();
    const detach = tracker.attach(video as unknown as HTMLMediaElement, { mediaType: 'video', videoId: '/movie.mp4' });
    for (const duration of [20, 30, 40]) {
      video.playing(); advance(duration); video.currentTime += duration; video.pause(); advance(15);
    }
    detach();
    expect(seconds()).toBe(90);
    expect(events[events.length - 1].currentPosition).toBe(90);
  });

  it('counts actual playing only and stops while waiting or seeking', () => {
    const media = new Media();
    tracker.attach(media as unknown as HTMLMediaElement, { mediaType: 'sentence', videoId: '/movie.mp4' });
    media.playing(); advance(5);
    media.dispatchEvent(new Event('waiting')); advance(12);
    media.playing(); advance(7);
    media.seeking = true; media.dispatchEvent(new Event('seeking')); advance(20);
    media.seeking = false; media.dispatchEvent(new Event('seeked')); advance(4);
    media.pause();
    expect(seconds()).toBe(16);
    expect(events.every(event => event.currentPosition === undefined)).toBe(true);
  });

  it('only counts one player when video and audio switch, including periodic and final flushes', () => {
    const video = new Media();
    const audio = new Media();
    const detachVideo = tracker.attach(video as unknown as HTMLMediaElement, { mediaType: 'video', videoId: '/a' });
    const detachAudio = tracker.attach(audio as unknown as HTMLMediaElement, { mediaType: 'review', videoId: '/b' });
    video.playing(); advance(10);
    audio.playing(); video.pause(); advance(5); tracker.flush(); advance(3);
    audio.pause(); detachVideo(); detachAudio();
    expect(seconds()).toBe(18);
    expect(events.filter(event => event.mediaType === 'review').reduce((sum, event) => sum + event.endedAt - event.startedAt, 0)).toBe(8000);
  });

  it('does not write an initial zero position before a video is restored and played', () => {
    const video = new Media();
    const detach = tracker.attach(video as unknown as HTMLMediaElement, { mediaType: 'video', videoId: '/movie' });
    video.dispatchEvent(new Event('emptied'));
    video.pause();
    detach();
    expect(events).toEqual([]);
  });
});
