import { act, renderHook } from '@testing-library/react';
import { useSentenceStudy } from './useSentenceStudy';
import { ipcClient } from '../services/ipcClient';

const mockPlayer = { currentTime: jest.fn(), pause: jest.fn() };
const mockPlayerRef = { current: mockPlayer };
const mockExitAll = jest.fn();
let mockSubtitles: { text: string; start: number; end: number }[];
let mockVideoPath: string | null = '/movie.mp4';
let mockIsLoaded = true;
let mockDuration = 120;

jest.mock('../contexts/AppContext', () => ({
  useVideo: () => ({
    videoPath: mockVideoPath,
    isLoaded: mockIsLoaded,
    duration: mockDuration,
    playerRef: mockPlayerRef
  })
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

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

type TranscribeResult = Awaited<ReturnType<typeof ipcClient.transcribeVideo>>;
type ExtractResult = Awaited<ReturnType<typeof ipcClient.extractSentenceAudio>>;

beforeEach(() => {
  jest.clearAllMocks();
  mockIpc.transcribeVideo.mockReset();
  mockIpc.extractSentenceAudio.mockReset();
  mockIpc.saveSentence.mockReset();
  mockIpc.getSavedSentences.mockReset();
  mockIpc.readSentenceAudio.mockReset();
  mockPlayerRef.current = mockPlayer;
  mockVideoPath = '/movie.mp4';
  mockIsLoaded = true;
  mockDuration = 120;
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

it('keeps only English from mixed and bilingual cues in the clip reference text', async () => {
  mockSubtitles = [
    { start: 0, end: 20, text: '持续的中文字幕' },
    { start: 10, end: 14, text: 'Keep learning. 继续学习。' },
    { start: 11, end: 15, text: '中文轨' }
  ];
  const { result } = renderHook(useSentenceStudy);
  await act(async () => { await result.current.capture(); });
  expect(result.current.clip?.text).toBe('Keep learning.');
  expect(mockIpc.transcribeVideo).not.toHaveBeenCalled();
});

it('removes legacy subtitle formatting and Chinese translation from an extracted sentence', async () => {
  mockSubtitles = [{ start: 10, end: 14, text: '{\\fs16\\an2\\b0}中文\nI can hear it.\n我能听见。' }];
  const { result } = renderHook(useSentenceStudy);
  await act(async () => { await result.current.capture(); });
  expect(result.current.clip?.text).toBe('I can hear it.');
  expect(mockIpc.transcribeVideo).not.toHaveBeenCalled();
});

it('falls back to ASR when only Chinese subtitles are active', async () => {
  mockSubtitles = [{ start: 10, end: 14, text: '只有中文。' }];
  mockIpc.transcribeVideo.mockResolvedValue({ success: true, cues: [{ start: 10, end: 14, text: 'English from ASR.' }] });
  const { result } = renderHook(useSentenceStudy);
  await act(async () => { await result.current.capture(); });
  expect(mockIpc.transcribeVideo).toHaveBeenCalledTimes(1);
  expect(result.current.clip?.text).toBe('English from ASR.');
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

it('passes a strict English next-cue boundary for tail search, but ignores overlapping cues', async () => {
  mockSubtitles = [
    { start: 8, end: 11, text: 'I wanted to' },
    { start: 11.1, end: 13, text: 'learn English.' },
    { start: 13.1, end: 13.5, text: '我想学英语。' },
    { start: 14, end: 16, text: 'Next sentence.' }
  ];
  const { result, rerender } = renderHook(useSentenceStudy);
  await act(async () => { await result.current.capture(); });
  expect(mockIpc.extractSentenceAudio).toHaveBeenLastCalledWith({
    videoPath: '/movie.mp4', start: 8, end: 13, completeSentence: true, nextCueStart: 14
  });

  mockSubtitles[3] = { start: 12.9, end: 16, text: 'Overlapping sentence.' };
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
  expect(result.current.busy).toBeNull();
});

it('keeps an explicit error when sentence extraction fails', async () => {
  mockIpc.extractSentenceAudio.mockResolvedValue({ success: false, error: '音频提取服务不可用' });
  const { result } = renderHook(useSentenceStudy);
  await act(async () => { await result.current.capture(); });
  expect(result.current.error).toBe('音频提取服务不可用');
  expect(result.current.clip).toBeNull();
  expect(result.current.busy).toBeNull();
});

it('does not truncate long English reference text', async () => {
  const longSentence = `This is a long subtitle ${'with every word preserved '.repeat(160)}and an ending.`.trim();
  mockSubtitles = [{ start: 10, end: 14, text: longSentence }];
  const { result } = renderHook(useSentenceStudy);
  await act(async () => { await result.current.capture(); });
  expect(result.current.clip?.text).toBe(longSentence);
  expect(result.current.clip?.text).toHaveLength(longSentence.length);
});

it('ignores an ASR completion after the video path has changed', async () => {
  mockSubtitles = [];
  const pending = deferred<TranscribeResult>();
  mockIpc.transcribeVideo.mockReturnValue(pending.promise);
  const { result, rerender } = renderHook(useSentenceStudy);
  let capturePromise!: Promise<void>;
  act(() => { capturePromise = result.current.capture(); });
  expect(mockIpc.transcribeVideo).toHaveBeenCalledTimes(1);

  mockVideoPath = '/next.mp4';
  rerender();
  await act(async () => {
    pending.resolve({ success: true, cues: [{ start: 10, end: 14, text: 'Old video sentence.' }] });
    await capturePromise;
  });

  expect(result.current.clip).toBeNull();
  expect(result.current.error).toBe('');
  expect(mockIpc.extractSentenceAudio).not.toHaveBeenCalled();
});

it('ignores an audio extraction completion after the video path has changed', async () => {
  const pending = deferred<ExtractResult>();
  mockIpc.extractSentenceAudio.mockReturnValue(pending.promise);
  const { result, rerender } = renderHook(useSentenceStudy);
  let capturePromise!: Promise<void>;
  act(() => { capturePromise = result.current.capture(); });
  expect(mockIpc.extractSentenceAudio).toHaveBeenCalledTimes(1);

  mockVideoPath = '/next.mp4';
  rerender();
  await act(async () => {
    pending.resolve({ success: true, audioBase64: 'old-audio', start: 7.7, end: 14 });
    await capturePromise;
  });

  expect(result.current.clip).toBeNull();
  expect(result.current.error).toBe('');
});

it('does not let a stale capture overwrite the new video clip', async () => {
  mockSubtitles = [];
  const oldTranscription = deferred<TranscribeResult>();
  mockIpc.transcribeVideo.mockReturnValueOnce(oldTranscription.promise);
  const { result, rerender } = renderHook(useSentenceStudy);
  let oldCapture!: Promise<void>;
  act(() => { oldCapture = result.current.capture(); });

  mockVideoPath = '/next.mp4';
  mockSubtitles = [{ start: 10, end: 14, text: 'New video sentence.' }];
  mockIpc.extractSentenceAudio.mockResolvedValueOnce({ success: true, audioBase64: 'new-audio', start: 9.8, end: 14.2 });
  rerender();
  await act(async () => { await result.current.capture(); });
  expect(result.current.clip?.text).toBe('New video sentence.');

  await act(async () => {
    oldTranscription.resolve({ success: true, cues: [{ start: 10, end: 14, text: 'Old video sentence.' }] });
    await oldCapture;
  });
  expect(result.current.clip?.text).toBe('New video sentence.');
  expect(result.current.error).toBe('');
  expect(mockIpc.extractSentenceAudio).toHaveBeenCalledTimes(1);
});

it('clears the previous clip when switching to another video', async () => {
  const { result, rerender } = renderHook(useSentenceStudy);
  await act(async () => { await result.current.capture(); });
  expect(result.current.clip?.text).toBe('I wanted to learn English.');

  mockVideoPath = '/next.mp4';
  mockSubtitles = [{ start: 10, end: 14, text: 'New video sentence.' }];
  rerender();
  expect(result.current.clip).toBeNull();
  expect(result.current.error).toBe('');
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

it('normalizes bilingual saved reference text when opening a saved sentence', async () => {
  const saved = {
    id: 'saved', videoPath: '/movie.mp4', text: 'Good morning.\n早上好。', start: 10, end: 12, savedAt: '2026-12-18'
  };
  mockIpc.readSentenceAudio.mockResolvedValue({ success: true, audioBase64: 'old-audio' });
  const { result } = renderHook(useSentenceStudy);
  await act(async () => { await result.current.openSaved(saved); });
  expect(result.current.clip?.text).toBe('Good morning.');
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
