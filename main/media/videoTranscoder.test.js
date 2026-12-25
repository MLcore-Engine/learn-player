jest.mock('./ffmpeg', () => ({ ffmpeg: jest.fn() }));
jest.mock('../mediaProbe', () => ({ probeMedia: jest.fn() }));

const fs = require('fs');
const { ffmpeg } = require('./ffmpeg');
const { probeMedia } = require('../mediaProbe');
const { transcodeVideo, streamMaps, videoFilters, validateOutput } = require('./videoTranscoder');

function sourceMedia(overrides = {}) {
  return {
    duration: 4,
    hasVideo: true,
    videoCodec: 'h264',
    videoPixelFormat: 'yuv420p',
    videoWidth: 640,
    videoHeight: 360,
    videoFps: 25,
    hasAudio: true,
    audioCodec: 'aac',
    audioChannels: 2,
    streams: [
      { index: 0, type: 'video', codec: 'mjpeg', isAttachedPic: true },
      { index: 1, type: 'video', codec: 'h264' },
      { index: 2, type: 'audio', codec: 'aac', isDefault: false },
      { index: 3, type: 'audio', codec: 'aac', isDefault: true }
    ],
    videoStream: { index: 1 },
    audioStream: { index: 3 },
    ...overrides
  };
}

function outputMedia(overrides = {}) {
  return {
    duration: 4,
    formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
    hasVideo: true,
    videoCodec: 'h264',
    videoPixelFormat: 'yuv420p',
    videoWidth: 640,
    videoHeight: 360,
    hasAudio: true,
    audioCodec: 'aac',
    ...overrides
  };
}

function fakeCommand({ error = null } = {}) {
  const handlers = {};
  const calls = [];
  const command = {
    calls,
    inputOptions: jest.fn(() => command),
    outputOptions: jest.fn((...args) => { calls.push(args.flat()); return command; }),
    output: jest.fn(() => command),
    format: jest.fn(() => command),
    videoFilters: jest.fn(() => command),
    stderr: { on: jest.fn() },
    on: jest.fn((name, handler) => { handlers[name] = handler; return command; }),
    run: jest.fn(() => {
      Promise.resolve().then(() => {
        handlers.progress?.({ timemark: '00:00:02.00', currentFps: 25 });
        if (error) handlers.error?.(error, '', 'encoder failed');
        else handlers.end?.();
      });
    })
  };
  return command;
}

function strategy(overrides = {}) {
  return {
    action: 'transcode', outputFormat: 'mp4', duration: 4, known: true,
    hardwareEligible: false, ...overrides
  };
}

beforeEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  jest.spyOn(fs.promises, 'rm').mockResolvedValue();
  probeMedia.mockResolvedValue(outputMedia());
});

afterEach(() => jest.restoreAllMocks());

describe('video transcoder', () => {
  it('maps the real video and default audio explicitly and remuxes both streams', async () => {
    const command = fakeCommand();
    ffmpeg.mockReturnValue(command);
    const info = sourceMedia();
    const result = await transcodeVideo({
      inputPath: '/in.mkv', outputPath: '/out.mp4', info, strategy: strategy({ action: 'remux' })
    });
    const options = command.calls.flat();
    expect(options).toEqual(expect.arrayContaining(['-map', '0:1', '0:3', '-c:v', 'copy', '-c:a', 'copy', '-sn', '-dn']));
    expect(options).not.toContain('libx264');
    expect(result).toMatchObject({ strategy: 'remux', encoder: 'copy' });
  });

  it('stream-copies video and only encodes audio for audio-only preparation', async () => {
    const command = fakeCommand();
    ffmpeg.mockReturnValue(command);
    await transcodeVideo({
      inputPath: '/in.mkv', outputPath: '/out.mp4', info: sourceMedia(),
      strategy: strategy({ action: 'audio-only', audioCodec: 'aac' })
    });
    const options = command.calls.flat();
    expect(options).toEqual(expect.arrayContaining(['-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k']));
    expect(options).not.toContain('libx264');
  });

  it('uses the non-experimental libopus encoder for WebM audio-only output', async () => {
    const command = fakeCommand();
    ffmpeg.mockReturnValue(command);
    probeMedia.mockResolvedValueOnce(outputMedia({ videoCodec: 'vp9', audioCodec: 'opus' }));
    await transcodeVideo({
      inputPath: '/in.mp4', outputPath: '/out.webm',
      info: sourceMedia({ videoCodec: 'vp9', audioCodec: 'aac' }),
      strategy: strategy({ action: 'audio-only', outputFormat: 'webm', audioCodec: 'opus' })
    });
    expect(command.calls.flat()).toEqual(expect.arrayContaining(['-c:v', 'copy', '-c:a', 'libopus']));
  });

  it('changes a failed WebM optimization to the reserved MP4 software fallback', async () => {
    const webm = fakeCommand({ error: new Error('WebM mux failed') });
    const mp4 = fakeCommand();
    ffmpeg.mockReturnValueOnce(webm).mockReturnValueOnce(mp4);
    const result = await transcodeVideo({
      inputPath: '/in.mp4', outputPath: '/out.webm',
      info: sourceMedia({ videoCodec: 'vp9', audioCodec: 'aac' }),
      strategy: strategy({ action: 'audio-only', outputFormat: 'webm', audioCodec: 'opus' })
    });
    expect(webm.format).toHaveBeenCalledWith('webm');
    expect(mp4.format).toHaveBeenCalledWith('mp4');
    expect(result).toMatchObject({ outputPath: '/out.mp4', outputFormat: 'mp4', strategy: 'transcode', encoder: 'libx264' });
  });

  it('keeps the measured faster software encoder as the default on a hardware-capable machine', async () => {
    const software = fakeCommand();
    ffmpeg.mockReturnValue(software);
    const result = await transcodeVideo({
      inputPath: '/in.avi', outputPath: '/out.mp4', info: sourceMedia({ videoCodec: 'mpeg4' }),
      strategy: strategy({ hardwareEligible: true })
    });
    expect(ffmpeg).toHaveBeenCalledTimes(1);
    expect(software.calls.flat()).toEqual(expect.arrayContaining(['-c:v', 'libx264']));
    expect(result.encoder).toBe('libx264');
  });

  it('falls back from a runtime software encoding failure to VideoToolbox and resets progress', async () => {
    const software = fakeCommand({ error: new Error('libx264 failed') });
    const hardware = fakeCommand();
    ffmpeg.mockReturnValueOnce(software).mockReturnValueOnce(hardware);
    const progress = jest.fn();
    const result = await transcodeVideo({
      inputPath: '/in.avi', outputPath: '/out.mp4', info: sourceMedia({ videoCodec: 'mpeg4' }),
      strategy: strategy({ hardwareEligible: true }), onProgress: progress
    });
    expect(ffmpeg).toHaveBeenCalledTimes(2);
    expect(hardware.calls.flat()).toEqual(expect.arrayContaining(['-c:v', 'h264_videotoolbox']));
    expect(software.calls.flat()).toEqual(expect.arrayContaining(['-c:v', 'libx264', '-crf', '20']));
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({ phase: 'fallback', percent: 0, encoder: 'h264_videotoolbox' }));
    expect(result.encoder).toBe('h264_videotoolbox');
  });

  it('also falls back when software exits successfully but output validation fails', async () => {
    const hardware = fakeCommand();
    const software = fakeCommand();
    ffmpeg.mockReturnValueOnce(software).mockReturnValueOnce(hardware);
    probeMedia.mockResolvedValueOnce(outputMedia({ videoPixelFormat: 'nv12', hasAudio: false }));
    const result = await transcodeVideo({
      inputPath: '/in.avi', outputPath: '/out.mp4', info: sourceMedia({ videoCodec: 'mpeg4' }),
      strategy: strategy({ hardwareEligible: true })
    });
    expect(result.encoder).toBe('h264_videotoolbox');
    expect(ffmpeg).toHaveBeenCalledTimes(2);
  });

  it('forces yuv420p for 10-bit input and only crops odd dimensions by one pixel', async () => {
    const command = fakeCommand();
    ffmpeg.mockReturnValue(command);
    await transcodeVideo({
      inputPath: '/in.webm', outputPath: '/out.mp4',
      info: sourceMedia({ videoCodec: 'vp9', videoPixelFormat: 'yuv420p10le', videoWidth: 641, videoHeight: 361 }),
      strategy: strategy()
    });
    expect(command.videoFilters).toHaveBeenCalledWith(['format=yuv420p', 'scale=trunc(iw/2)*2:trunc(ih/2)*2']);
    expect(command.calls.flat()).toEqual(expect.arrayContaining(['-pix_fmt', 'yuv420p', '-vsync', '0']));
  });

  it('does not add an audio map or AAC encoder for a silent source', async () => {
    const command = fakeCommand();
    ffmpeg.mockReturnValue(command);
    probeMedia.mockResolvedValueOnce(outputMedia({ hasAudio: false, audioCodec: '' }));
    await transcodeVideo({
      inputPath: '/silent.avi', outputPath: '/out.mp4',
      info: sourceMedia({ hasAudio: false, audioCodec: '', audioStream: null, streams: [{ index: 1, type: 'video' }] }),
      strategy: strategy()
    });
    const options = command.calls.flat();
    expect(options).toContain('0:1');
    expect(options).not.toContain('0:a:0?');
    expect(options).not.toContain('aac');
  });

  it('uses optional default stream selection only when probe data is unavailable', () => {
    expect(streamMaps(null)).toEqual(['-map', '0:v:0', '-map', '0:a:0?']);
    expect(videoFilters(sourceMedia(), false)).toEqual([]);
  });

  it('rejects output with lost audio, wrong duration or incompatible pixel format', () => {
    const info = sourceMedia();
    const selected = strategy();
    expect(() => validateOutput(outputMedia({ hasAudio: false, audioCodec: '' }), info, selected)).toThrow('丢失了音频');
    expect(() => validateOutput(outputMedia({ duration: 20 }), info, selected)).toThrow('时长');
    expect(() => validateOutput(outputMedia({ duration: 0.19 }), { ...info, duration: 1 }, selected)).toThrow('时长');
    expect(() => validateOutput(outputMedia({ videoPixelFormat: 'yuv420p10le' }), info, selected)).toThrow('像素格式');
  });
});
