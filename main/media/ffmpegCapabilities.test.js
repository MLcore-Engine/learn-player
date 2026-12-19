const { parseFfmpegEncoders } = require('./ffmpegCapabilities');

describe('bundled FFmpeg encoder discovery', () => {
  it('discovers video encoders from ffmpeg -encoders without ffprobe', () => {
    const encoders = parseFfmpegEncoders(` Encoders:
  V..... = Video
  A..... = Audio
  V..... libx264              libx264 H.264
  V..... h264_videotoolbox    VideoToolbox H.264 Encoder
  V..... libvpx-vp9          libvpx VP9
  A..... aac                 AAC
  A..X.. libopus            Opus`);
    expect(encoders).toEqual(new Set(['libx264', 'h264_videotoolbox', 'libvpx-vp9']));
  });

  it('ignores audio encoders and malformed lines', () => {
    expect(parseFfmpegEncoders(' A..... aac\nnot an encoder\n')).toEqual(new Set());
  });
});
