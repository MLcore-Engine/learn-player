const {
  decideVideoStrategy, classifyContainer, canUseVideoToolbox
} = require('./videoStrategy');

function media(overrides = {}) {
  return {
    duration: 10,
    formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
    hasVideo: true,
    videoCodec: 'h264',
    videoPixelFormat: 'yuv420p',
    videoWidth: 1280,
    videoHeight: 720,
    videoFps: 30,
    videoProfile: 'High',
    hasAudio: true,
    audioCodec: 'aac',
    audioChannels: 2,
    ...overrides
  };
}

const capabilities = { encoders: new Set(['h264_videotoolbox', 'libx264', 'aac']) };

describe('video preparation strategy', () => {
  it('distinguishes MKV from WebM even though FFmpeg uses the same demuxer aliases', () => {
    expect(classifyContainer('matroska,webm', '/movie.mkv').family).toBe('matroska');
    expect(classifyContainer('matroska,webm', '/movie.webm').family).toBe('webm');
    expect(classifyContainer('mov,mp4,m4a,3gp,3g2,mj2', '/movie.m4v').family).toBe('mp4');
  });

  it('directly plays compatible MP4 H.264/AAC, including silent video', () => {
    expect(decideVideoStrategy('/movie.mp4', media())).toMatchObject({
      action: 'direct', mimeType: 'video/mp4'
    });
    expect(decideVideoStrategy('/silent.mov', media({ hasAudio: false, audioCodec: '' }))).toMatchObject({
      action: 'direct', mimeType: 'video/quicktime'
    });
  });

  it('directly plays standard WebM VP8/VP9 with Opus or Vorbis', () => {
    for (const videoCodec of ['vp8', 'vp9']) {
      for (const audioCodec of ['opus', 'vorbis']) {
        expect(decideVideoStrategy('/movie.webm', media({
          formatName: 'matroska,webm', videoCodec, videoProfile: videoCodec === 'vp9' ? 'Profile 0' : '',
          audioCodec
        }))).toMatchObject({ action: 'direct', mimeType: 'video/webm' });
      }
    }
  });

  it('remuxes container-only incompatibility without encoding', () => {
    expect(decideVideoStrategy('/movie.mkv', media({ formatName: 'matroska,webm' }))).toMatchObject({
      action: 'remux', outputFormat: 'mp4', extension: 'mp4'
    });
    expect(decideVideoStrategy('/movie.avi', media({ formatName: 'avi' }))).toMatchObject({
      action: 'remux', outputFormat: 'mp4'
    });
    expect(decideVideoStrategy('/movie.mp4', media({
      videoCodec: 'vp9', videoProfile: 'Profile 0', audioCodec: 'opus'
    }))).toMatchObject({ action: 'remux', outputFormat: 'webm' });
  });

  it('only encodes incompatible audio and preserves compatible video packets', () => {
    expect(decideVideoStrategy('/movie.mkv', media({
      formatName: 'matroska,webm', audioCodec: 'mp3'
    }))).toMatchObject({ action: 'audio-only', outputFormat: 'mp4', audioCodec: 'aac' });
    expect(decideVideoStrategy('/movie.mp4', media({
      videoCodec: 'vp9', videoProfile: 'Profile 0', audioCodec: 'aac'
    }))).toMatchObject({ action: 'audio-only', outputFormat: 'webm', audioCodec: 'opus' });
  });

  it('rejects 10-bit, non-8-bit and unsupported profile video for direct/remux paths', () => {
    expect(decideVideoStrategy('/movie.mp4', media({ videoPixelFormat: 'yuv420p10le' }))).toMatchObject({
      action: 'transcode', outputFormat: 'mp4'
    });
    expect(decideVideoStrategy('/movie.webm', media({
      formatName: 'matroska,webm', videoCodec: 'vp9', videoProfile: 'Profile 0', videoPixelFormat: 'yuv420p10le', audioCodec: 'opus'
    }))).toMatchObject({ action: 'transcode', outputFormat: 'mp4' });
    expect(decideVideoStrategy('/movie.webm', media({
      formatName: 'matroska,webm', videoCodec: 'vp9', videoProfile: 'Profile 2', audioCodec: 'opus'
    }))).toMatchObject({ action: 'transcode' });
  });

  it('uses the actual container MIME rather than a misleading extension', () => {
    expect(decideVideoStrategy('/actually-mp4.webm', media()).mimeType).toBe('video/mp4');
  });

  it('only enables VideoToolbox for capable macOS 8-bit sources', () => {
    const eligible = media({ videoCodec: 'mpeg4', videoPixelFormat: 'yuv420p' });
    expect(canUseVideoToolbox(eligible, capabilities, 'darwin')).toBe(true);
    expect(canUseVideoToolbox(eligible, capabilities, 'win32')).toBe(false);
    expect(canUseVideoToolbox(eligible, { encoders: new Set(['libx264']) }, 'darwin')).toBe(false);
    expect(canUseVideoToolbox(media({ videoPixelFormat: 'yuv420p10le' }), capabilities, 'darwin')).toBe(false);
    expect(canUseVideoToolbox(media({ videoWidth: 8192, videoHeight: 4320 }), capabilities, 'darwin')).toBe(false);
  });

  it('falls back to a known software transcode when probing failed', () => {
    expect(decideVideoStrategy('/unknown.avi', null)).toMatchObject({
      action: 'transcode', outputFormat: 'mp4', hardwareEligible: false, known: false
    });
  });
});
