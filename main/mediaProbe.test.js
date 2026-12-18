const { parseFfmpegBanner } = require('./mediaProbe');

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
});
