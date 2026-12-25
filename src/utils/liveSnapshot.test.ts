import { DEFAULT_LIVE_SETTINGS, type LiveSnapshot } from '../types/live';
import { buildLiveSnapshot, maskLiveSensitiveText, safeLiveMediaUrl, stripLiveReasoning } from './liveSnapshot';
import { splitBilingualCue } from './liveSubtitles';

const input = {
  mediaUrl: 'http://127.0.0.1:6459/video?token=scoped-token',
  position: 12.5,
  duration: 100,
  playing: true,
  rate: 1.25,
  observedAt: 1234,
  english: 'Hello world',
  translation: '你好世界',
  selectedText: 'world',
  explanation: 'A greeting.',
  explaining: false,
  todaySeconds: 120,
  totalSeconds: 3600,
  todayLearned: 3,
  hidden: false,
  settings: DEFAULT_LIVE_SETTINGS
};

describe('live snapshot privacy', () => {
  it('accepts only the scoped loopback video token URL', () => {
    expect(safeLiveMediaUrl(input.mediaUrl)).toBe(input.mediaUrl);
    expect(safeLiveMediaUrl('file:///Users/alice/private.mp4')).toBeNull();
    expect(safeLiveMediaUrl('https://example.com/video?token=x')).toBeNull();
    expect(safeLiveMediaUrl('http://127.0.0.1:6459/video')).toBeNull();
    expect(safeLiveMediaUrl('http://127.0.0.1:6459/video?token=x&token=y')).toBeNull();
  });

  it('masks every public text/media field in privacy mode', () => {
    const snapshot = buildLiveSnapshot({ ...input, settings: { ...DEFAULT_LIVE_SETTINGS, privacy: true } });
    expect(snapshot).toMatchObject({
      mediaUrl: null, english: '', translation: '', selectedText: '', explanation: '',
      explaining: false, playing: false, hidden: true,
      todaySeconds: 0, totalSeconds: 0, todayLearned: null
    });
    expect(snapshot.position).toBe(12.5);
  });

  it('honors translation/stats/dictation toggles and strips reasoning', () => {
    const snapshot = buildLiveSnapshot({
      ...input,
      explanation: '<thinking>private chain</thinking>Answer',
      settings: { ...DEFAULT_LIVE_SETTINGS, showTranslation: false, showStats: false }
    });
    expect(snapshot.explanation).toBe('Answer');
    expect(snapshot.translation).toBe('');
    expect(snapshot.todaySeconds).toBe(0);
    expect(snapshot.todayLearned).toBeNull();
    expect(buildLiveSnapshot({ ...input, hidden: true }).english).toBe('');
  });

  it('never publishes filesystem paths or raw reasoning', () => {
    expect(maskLiveSensitiveText('Loaded /Users/alice/secret/video.mp4')).toBe('Loaded [path hidden]');
    expect(stripLiveReasoning('<reasoning>secret</reasoning>Visible')).toBe('Visible');
  });

  it('contains every shared snapshot field', () => {
    const snapshot: LiveSnapshot = buildLiveSnapshot(input);
    expect(Object.keys(snapshot).sort()).toEqual([
      'mediaUrl', 'position', 'duration', 'playing', 'rate', 'observedAt', 'english',
      'translation', 'selectedText', 'explanation', 'explaining', 'todaySeconds',
      'totalSeconds', 'todayLearned', 'hidden', 'settings'
    ].sort());
  });
});

describe('raw bilingual cues', () => {
  it('splits original lines without inventing a translation', () => {
    expect(splitBilingualCue({ start: 1, end: 2, text: 'Hello world\n你好世界\n\nAgain' })).toEqual({
      english: 'Hello world\nAgain', translation: '你好世界'
    });
    expect(splitBilingualCue({ start: 1, end: 2, text: 'English only' })).toEqual({
      english: 'English only', translation: ''
    });
    expect(splitBilingualCue(null)).toEqual({ english: '', translation: '' });
  });
});

it('does not serialize personal review or story fields when stats are disabled', () => {
  const value = buildLiveSnapshot({
    ...input,
    settings: { ...DEFAULT_LIVE_SETTINGS, showStats: false },
    showcase: {
      feature: 'review', transcript: [], sentence: null, review: null, plan: null, records: [],
      reviewCard: { question: 'Private question', answer: 'Private answer', revealed: true },
      story: { title: 'Private story', english: 'Private content', translation: '私密', blind: false }
    }
  });
  expect(value.showcase?.reviewCard).toBeNull();
  expect(value.showcase?.story).toBeNull();
});
