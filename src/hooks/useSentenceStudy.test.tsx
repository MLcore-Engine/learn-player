import { act, renderHook } from '@testing-library/react';
import { useSentenceStudy } from './useSentenceStudy';
import { ipcClient } from '../services/ipcClient';

const mockPlayer = { currentTime: jest.fn(), pause: jest.fn() };
const mockPlayerRef = { current: mockPlayer };
const mockExitAll = jest.fn();
let mockSubtitles: { text: string; start: number; end: number }[];

jest.mock('../contexts/AppContext', () => ({
  useVideo: () => ({ videoPath: '/movie.mp4', isLoaded: true, duration: 120, playerRef: mockPlayerRef })
}));
jest.mock('../contexts/ListeningContext', () => ({ useListening: () => ({ exitAll: mockExitAll }) }));
jest.mock('../contexts/SubtitleContext', () => ({ useSubtitles: () => ({ subtitles: mockSubtitles }) }));
jest.mock('../services/ipcClient', () => ({
  ipcClient: {
    transcribeVideo: jest.fn(), extractSentenceAudio: jest.fn(), saveSentence: jest.fn(),
    getSavedSentences: jest.fn(), readSentenceAudio: jest.fn()
  }
}));

const mockIpc = ipcClient as jest.Mocked<typeof ipcClient>;

beforeEach(() => {
  jest.clearAllMocks();
  mockPlayer.currentTime.mockReturnValue(12);
  mockSubtitles = [{ start: 8, end: 11, text: 'I wanted to' }, { start: 11.1, end: 13, text: 'learn English.' }];
  mockIpc.extractSentenceAudio.mockResolvedValue({ success: true, audioBase64: 'clip-data', start: 7.7, end: 14 });
});

it('freezes a sentence across subtitle cues and never seeks the video for the clip', async () => {
  const { result, rerender } = renderHook(useSentenceStudy);
  await act(async () => { await result.current.capture(); });
  expect(mockExitAll).toHaveBeenCalledTimes(1);
  expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
  expect(mockPlayer.currentTime).toHaveBeenCalledWith();
  expect(mockPlayer.currentTime).toHaveBeenCalledTimes(1);
  expect(mockIpc.extractSentenceAudio).toHaveBeenCalledWith({ videoPath: '/movie.mp4', start: 8, end: 13, completeSentence: true });
  expect(result.current.clip?.text).toBe('I wanted to learn English.');
  expect(result.current.clip?.start).toBe(7.7);
  expect(result.current.clip?.end).toBe(14);

  mockPlayer.currentTime.mockReturnValue(90);
  mockSubtitles = [{ start: 89, end: 91, text: 'A different sentence.' }];
  rerender();
  expect(result.current.clip?.text).toBe('I wanted to learn English.');
});

it('recognizes a short region without publishing replacement video subtitles', async () => {
  mockSubtitles = [];
  mockIpc.transcribeVideo.mockResolvedValue({ success: true, cues: [{ start: 10, end: 14, text: 'Good morning.' }] });
  const { result } = renderHook(useSentenceStudy);
  await act(async () => { await result.current.capture(); });
  expect(mockIpc.transcribeVideo).toHaveBeenCalledWith({ videoPath: '/movie.mp4', startTime: 2, duration: 20, publishSubtitles: false });
  expect(result.current.clip?.text).toBe('Good morning.');
});

it('removes legacy subtitle formatting from an extracted sentence', async () => {
  mockSubtitles = [{ start: 10, end: 14, text: '{\\fs16\\an2\\b0}中文\nI can hear it.' }];
  const { result } = renderHook(useSentenceStudy);
  await act(async () => { await result.current.capture(); });
  expect(result.current.clip?.text).toBe('中文 I can hear it.');
  expect(mockIpc.transcribeVideo).not.toHaveBeenCalled();
});

it('falls back to ASR when the playhead is in a gap beyond the nearby-cue window', async () => {
  mockSubtitles = [{ start: 8, end: 11, text: 'An earlier sentence.' }];
  mockPlayer.currentTime.mockReturnValue(20);
  mockIpc.transcribeVideo.mockResolvedValue({
    success: true,
    cues: [{ start: 18, end: 22, text: 'The sentence in the gap.' }, { start: 26, end: 28, text: 'Next sentence.' }]
  });

  const { result } = renderHook(useSentenceStudy);
  await act(async () => { await result.current.capture(); });

  expect(mockIpc.transcribeVideo).toHaveBeenCalledWith({ videoPath: '/movie.mp4', startTime: 10, duration: 20, publishSubtitles: false });
  expect(mockIpc.extractSentenceAudio).toHaveBeenCalledWith({
    videoPath: '/movie.mp4', start: 18, end: 22, completeSentence: true, nextCueStart: 26
  });
  expect(result.current.clip?.text).toBe('The sentence in the gap.');
  expect(result.current.error).toBe('');
});

it('passes a strict next-cue boundary for tail search, but ignores overlapping cues', async () => {
  mockSubtitles = [
    { start: 8, end: 11, text: 'I wanted to' },
    { start: 11.1, end: 13, text: 'learn English.' },
    { start: 14, end: 16, text: 'Next sentence.' }
  ];
  const { result, rerender } = renderHook(useSentenceStudy);
  await act(async () => { await result.current.capture(); });
  expect(mockIpc.extractSentenceAudio).toHaveBeenLastCalledWith({
    videoPath: '/movie.mp4', start: 8, end: 13, completeSentence: true, nextCueStart: 14
  });

  mockSubtitles[2] = { start: 12.9, end: 16, text: 'Overlapping sentence.' };
  rerender();
  await act(async () => { await result.current.capture(); });
  expect(mockIpc.extractSentenceAudio).toHaveBeenLastCalledWith({
    videoPath: '/movie.mp4', start: 8, end: 13, completeSentence: true
  });
});

it('keeps the no-sentence error when ASR also returns no nearby cue', async () => {
  mockSubtitles = [{ start: 8, end: 11, text: 'An earlier sentence.' }];
  mockPlayer.currentTime.mockReturnValue(20);
  mockIpc.transcribeVideo.mockResolvedValue({ success: true, cues: [] });
  const { result } = renderHook(useSentenceStudy);
  await act(async () => { await result.current.capture(); });
  expect(mockIpc.transcribeVideo).toHaveBeenCalledTimes(1);
  expect(mockIpc.extractSentenceAudio).not.toHaveBeenCalled();
  expect(result.current.error).toContain('当前附近没有识别到句子');
});

it('saves the recording and opens it without extracting the source video again', async () => {
  const { result } = renderHook(useSentenceStudy);
  await act(async () => { await result.current.capture(); });
  const clip = result.current.clip!;
  const sentence = { id: 'saved', videoPath: clip.videoPath, text: clip.text, start: clip.start, end: clip.end, savedAt: '2026-12-18' };
  mockIpc.saveSentence.mockResolvedValue({ success: true, sentence });
  mockIpc.getSavedSentences.mockResolvedValue({ success: true, sentences: [sentence] });
  await act(async () => { await result.current.save(); });
  expect(mockIpc.saveSentence).toHaveBeenCalledWith(clip);
  expect(result.current.isSaved).toBe(true);

  mockIpc.readSentenceAudio.mockResolvedValue({ success: true, audioBase64: 'stored-data' });
  await act(async () => { await result.current.openSaved(sentence); });
  expect(mockIpc.readSentenceAudio).toHaveBeenCalledWith('saved');
  expect(mockIpc.extractSentenceAudio).toHaveBeenCalledTimes(1);
  expect(result.current.clip?.audioBase64).toBe('stored-data');
});

it('extends the tail of a saved sentence and keeps the existing text', async () => {
  const { result } = renderHook(useSentenceStudy);
  const saved = { id: 'saved', videoPath: '/old.mp4', text: 'Good morning.', start: 10, end: 12, savedAt: '2026-12-18' };
  mockIpc.readSentenceAudio.mockResolvedValue({ success: true, audioBase64: 'old-audio' });
  await act(async () => { await result.current.openSaved(saved); });
  mockIpc.extractSentenceAudio.mockResolvedValue({ success: true, audioBase64: 'complete-audio', start: 10, end: 12.5 });
  await act(async () => { await result.current.adjustClip(0, 0.5); });
  expect(mockIpc.extractSentenceAudio).toHaveBeenCalledWith({ videoPath: '/old.mp4', start: 10, end: 12.5 });
  expect(result.current.clip).toEqual({ id: 'saved', videoPath: '/old.mp4', text: 'Good morning.', start: 10, end: 12.5, audioBase64: 'complete-audio' });
  mockIpc.saveSentence.mockResolvedValue({ success: true, sentence: { ...saved, end: 12.5 } });
  mockIpc.getSavedSentences.mockResolvedValue({ success: true, sentences: [{ ...saved, end: 12.5 }] });
  await act(async () => { await result.current.save(); });
  expect(mockIpc.saveSentence).toHaveBeenCalledWith(expect.objectContaining({ id: 'saved', end: 12.5 }));
  expect(mockPlayer.currentTime).not.toHaveBeenCalled();
});
