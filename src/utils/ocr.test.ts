import { recognizeSubtitleFromVideo, clearOcrCache, DEFAULT_OCR_MODEL, OCR_FALLBACK_MODEL } from './ocr';
import { ipcClient } from '../services/ipcClient';

jest.mock('../services/ipcClient', () => ({
  ipcClient: {
    isAvailable: jest.fn(() => true),
    getApiKey: jest.fn(async () => ({ success: true, hasApiKey: true, modelUrl: 'https://api.stepfun.com/v1/chat/completions' })),
    performAIRequest: jest.fn(async () => ({ success: true, data: { choices: [{ message: { content: 'Hello world' } }] } }))
  }
}));

interface MockCanvas {
  width: number;
  height: number;
  getContext: jest.Mock;
  toDataURL: jest.Mock;
}

describe('OCR frame recognition', () => {
  let canvases: MockCanvas[];
  let drawImage: jest.Mock;

  beforeEach(() => {
    clearOcrCache();
    canvases = [];
    drawImage = jest.fn();
    (ipcClient.isAvailable as jest.Mock).mockReturnValue(true);
    (ipcClient.getApiKey as jest.Mock).mockResolvedValue({
      success: true,
      hasApiKey: true,
      modelUrl: 'https://api.stepfun.com/v1/chat/completions'
    });
    (ipcClient.performAIRequest as jest.Mock).mockClear();
    (ipcClient.performAIRequest as jest.Mock).mockResolvedValue({
      success: true,
      data: { choices: [{ message: { content: 'Hello world' } }] }
    });

    jest.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag !== 'canvas') throw new Error(`Unexpected element: ${tag}`);
      const context = {
        drawImage,
        getImageData: jest.fn(() => ({ data: new Uint8ClampedArray(4) })),
        putImageData: jest.fn(),
        imageSmoothingEnabled: true
      };
      const canvas: MockCanvas = {
        width: 0,
        height: 0,
        getContext: jest.fn(() => context),
        toDataURL: jest.fn(() => 'data:image/png;base64,test')
      };
      canvases.push(canvas);
      return canvas as unknown as HTMLCanvasElement;
    });
  });

  afterEach(() => jest.restoreAllMocks());

  const video = (
    time: number,
    overrides: Partial<HTMLVideoElement> = {}
  ): HTMLVideoElement => ({
    currentSrc: 'file:///video.mp4',
    src: 'file:///video.mp4',
    currentTime: time,
    videoWidth: 1920,
    videoHeight: 1080,
    clientWidth: 960,
    clientHeight: 540,
    ...overrides
  } as HTMLVideoElement);

  it('caches successful recognition for the same frame', async () => {
    await expect(recognizeSubtitleFromVideo(video(10))).resolves.toBe('Hello world');
    await expect(recognizeSubtitleFromVideo(video(10))).resolves.toBe('Hello world');
    expect(ipcClient.performAIRequest).toHaveBeenCalledTimes(1);
  });

  it('does not reuse the cache for a different frame or millisecond timestamp', async () => {
    await recognizeSubtitleFromVideo(video(10));
    await recognizeSubtitleFromVideo(video(10.001));
    await recognizeSubtitleFromVideo(video(11));
    expect(ipcClient.performAIRequest).toHaveBeenCalledTimes(3);
  });

  it('includes display dimensions and actual crop geometry in the cache key', async () => {
    await recognizeSubtitleFromVideo(video(10));
    await recognizeSubtitleFromVideo(video(10, { clientWidth: 960, clientHeight: 540 }));
    await recognizeSubtitleFromVideo(video(10, { clientWidth: 3840, clientHeight: 2160 }));

    expect(ipcClient.performAIRequest).toHaveBeenCalledTimes(2);
    // 240 / (1080 * 2) falls below the floor, so the larger display crops 15%.
    expect(drawImage.mock.calls[2][4]).toBe(162);
  });

  it('keeps at least 15% of the source frame and describes the real crop in the prompt', async () => {
    await recognizeSubtitleFromVideo(video(10, { clientWidth: 3840, clientHeight: 2160 }));

    const sourceDraw = drawImage.mock.calls[0];
    const scaledDraw = drawImage.mock.calls[1];
    expect(sourceDraw[3]).toBe(1920);
    expect(sourceDraw[4]).toBe(162);
    expect(sourceDraw[4] / 1080).toBeGreaterThanOrEqual(0.15);
    expect(scaledDraw[3]).toBe(2048);
    expect(scaledDraw[4]).toBe(173);

    const request = (ipcClient.performAIRequest as jest.Mock).mock.calls[0][0];
    expect(request.model).toBe(DEFAULT_OCR_MODEL);
    expect(request.messages[0].content[0].image_url.detail).toBe('high');
    expect(request.messages[0].content[1].text).toContain('82.0%–97.0%');
  });

  it('supports a model override and keeps the longest edge capped for 4K frames', async () => {
    await recognizeSubtitleFromVideo(
      video(10, { videoWidth: 3840, videoHeight: 2160, clientWidth: 1920, clientHeight: 1080 }),
      10,
      { model: 'step-3.7-flash' }
    );

    expect(canvases[1].width).toBe(2048);
    expect(Math.max(canvases[1].width, canvases[1].height)).toBeLessThanOrEqual(2048);
    expect(canvases[1].toDataURL).toHaveBeenCalledWith('image/png');
    expect((ipcClient.performAIRequest as jest.Mock).mock.calls[0][0].model).toBe('step-3.7-flash');
  });

  it('falls back to a multimodal model when the default vision model is unavailable', async () => {
    (ipcClient.performAIRequest as jest.Mock)
      .mockResolvedValueOnce({ success: false, error: 'Request failed with status code 404' })
      .mockResolvedValueOnce({ success: true, data: { choices: [{ message: { content: 'Hello world' } }] } });

    await expect(recognizeSubtitleFromVideo(video(10))).resolves.toBe('Hello world');

    const calls = (ipcClient.performAIRequest as jest.Mock).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][0].model).toBe(DEFAULT_OCR_MODEL);
    expect(calls[1][0].model).toBe(OCR_FALLBACK_MODEL);
  });

  it('does not retry when the failure is unrelated to model availability', async () => {
    (ipcClient.performAIRequest as jest.Mock).mockResolvedValue({ success: false, error: 'network down' });

    await expect(recognizeSubtitleFromVideo(video(10))).rejects.toThrow('network down');
    expect(ipcClient.performAIRequest).toHaveBeenCalledTimes(1);
  });
});
