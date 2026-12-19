const { parseFfmpegBanner, createMediaProbeCache } = require('./mediaProbe');

const MP4_BANNER = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'movie.mp4':
  Metadata:
    major_brand     : isom
  Duration: 00:01:34.60, start: 0.000000, bitrate: 65 kb/s
    Stream #0:0(und): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 320x240 [SAR 1:1 DAR 4:3], 1 kb/s, 10 fps, 10 tbr, 10240 tbn, 20 tbc (default)
    Stream #0:1(und): Audio: aac (LC) (mp4a / 0x6134706D), 22050 Hz, mono, fltp, 106 kb/s (default)
At least one output file must be specified`;

const MKV_BANNER = `Input #0, matroska,webm, from 'clip.mkv':
  Duration: 00:00:07.00, start: 0.000000, bitrate: 110 kb/s
    Stream #0:0: Video: h264, yuv420p, 1920x1080, 25 fps
    Stream #0:1: Audio: mp3, 48000 Hz, stereo`;

describe('parseFfmpegBanner', () => {
  it('parses duration, container and codecs from an mp4 banner', () => {
    const info = parseFfmpegBanner(MP4_BANNER);
    expect(info.duration).toBeCloseTo(94.6, 2);
    expect(info.formatName).toContain('mp4');
    expect(info.videoCodec).toBe('h264');
    expect(info.audioCodec).toBe('aac');
    expect(info.hasVideo).toBe(true);
    expect(info.hasAudio).toBe(true);
  });

  it('parses matroska containers and non-aac audio', () => {
    const info = parseFfmpegBanner(MKV_BANNER);
    expect(info.formatName).toContain('matroska');
    expect(info.videoCodec).toBe('h264');
    expect(info.audioCodec).toBe('mp3');
    expect(info.duration).toBeCloseTo(7, 2);
  });

  it('reports missing audio and unknown durations without throwing', () => {
    const silent = `Input #0, mov,mp4, from 'silent.mp4':
  Duration: N/A, bitrate: N/A
    Stream #0:0: Video: hevc, yuv420p, 1920x1080`;
    const info = parseFfmpegBanner(silent);
    expect(info.hasAudio).toBe(false);
    expect(info.audioCodec).toBe('');
    expect(info.videoCodec).toBe('hevc');
    expect(info.duration).toBe(0);
  });

  it('returns an empty result for junk input', () => {
    expect(parseFfmpegBanner('not a banner')).toEqual({
      duration: 0, formatName: '', videoCodec: '', audioCodec: '', hasVideo: false, hasAudio: false
    });
    expect(parseFfmpegBanner(undefined).hasVideo).toBe(false);
  });

  it('selects the real video instead of preceding cover art and prefers default audio', () => {
    const info = parseFfmpegBanner(`Input #0, matroska,webm, from 'movie.mkv':
  Duration: 00:00:03.00, bitrate: 100 kb/s
    Stream #0:0: Video: mjpeg (attached pic), yuvj420p, 320x240 [SAR 1:1 DAR 4:3]
    Stream #0:1: Video: h264 (High), yuv420p10le, 1920x1080, 25 fps
    Side data:
      displaymatrix: rotation of -90.00 degrees
    Stream #0:2(eng): Audio: aac (LC), 48000 Hz, stereo, fltp
    Stream #0:3(jpn): Audio: aac (LC) (default), 48000 Hz, 5.1(side), fltp
    Stream #0:4(eng): Subtitle: ass
    Stream #0:5: Attachment: ttf`);
    expect(info.videoStream.index).toBe(1);
    expect(info.videoPixelFormat).toBe('yuv420p10le');
    expect(info.videoStream.rotation).toBe(-90);
    expect(info.audioStream.index).toBe(3);
    expect(info.audioChannels).toBe(6);
    expect(info.subtitleCount).toBe(1);
    expect(info.attachmentCount).toBe(2);
  });

  it('parses WebM VP9/Opus and MPEG-TS program stream indexes', () => {
    const webm = parseFfmpegBanner(`Input #0, matroska,webm, from 'movie.webm':
  Duration: 00:00:02.50, bitrate: 80 kb/s
    Stream #0:0: Video: vp9 (Profile 0), yuv420p(tv, progressive), 640x360, 30 fps
    Stream #0:1: Audio: opus, 48000 Hz, stereo, fltp`);
    expect(webm.videoCodec).toBe('vp9');
    expect(webm.videoPixelFormat).toBe('yuv420p');
    expect(webm.videoProfile).toBe('Profile 0');
    expect(webm.audioCodec).toBe('opus');

    const ts = parseFfmpegBanner(`Input #0, mpegts, from 'movie.ts':
  Duration: 00:00:01.00, bitrate: 50 kb/s
    Stream #0:1[0x101]: Video: h264 (High), yuv420p, 1280x720, 25 tbr
    Stream #0:2[0x102]: Audio: aac (LC), 48000 Hz, mono, fltp`);
    expect(ts.videoStream.index).toBe(1);
    expect(ts.audioStream.index).toBe(2);
    expect(ts.videoFps).toBe(25);
  });
});

describe('media probe cache', () => {
  it('coalesces concurrent probes and reuses a result for the same file version', async () => {
    let resolveProbe;
    const probe = jest.fn(() => new Promise(resolve => { resolveProbe = resolve; }));
    const cache = createMediaProbeCache({ probe });
    const stat = { size: 10, mtimeMs: 20 };
    const first = cache.get('/movie.mp4', stat);
    const second = cache.get('/movie.mp4', { ...stat });
    await Promise.resolve();
    expect(probe).toHaveBeenCalledTimes(1);
    resolveProbe({ hasVideo: true });
    await expect(first).resolves.toEqual({ hasVideo: true });
    await expect(second).resolves.toEqual({ hasVideo: true });
    await expect(cache.get('/movie.mp4', stat)).resolves.toEqual({ hasVideo: true });
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('does not reuse a probe after the source changes or after a failed probe', async () => {
    const probe = jest.fn()
      .mockRejectedValueOnce(new Error('bad file'))
      .mockResolvedValueOnce({ hasVideo: true });
    const cache = createMediaProbeCache({ probe });
    await expect(cache.get('/movie.mp4', { size: 10, mtimeMs: 20 })).rejects.toThrow('bad file');
    await expect(cache.get('/movie.mp4', { size: 10, mtimeMs: 20 })).resolves.toEqual({ hasVideo: true });
    await cache.get('/movie.mp4', { size: 11, mtimeMs: 20 });
    expect(probe).toHaveBeenCalledTimes(3);
  });
});
