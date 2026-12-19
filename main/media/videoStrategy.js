/**
 * Conservative Chromium-compatible video preparation decisions.
 *
 * A remux is preferred whenever both selected streams already fit a standard
 * browser container. If only audio is incompatible, video is stream-copied.
 * Full H.264 encoding is the last resort, never the default for MKV/AVI.
 */
const MP4_CODECS = new Set(['h264', 'avc1', 'avc']);
const WEBM_VIDEO_CODECS = new Set(['vp8', 'vp9']);
const MP4_AUDIO_CODECS = new Set(['aac', 'mp4a']);
const WEBM_AUDIO_CODECS = new Set(['opus', 'vorbis']);
const MP4_PIXEL_FORMATS = new Set(['yuv420p', 'yuvj420p']);
const WEBM_PIXEL_FORMATS = new Set(['yuv420p']);
const HW_PIXEL_FORMATS = new Set([
  'yuv420p', 'yuvj420p', 'nv12', 'nv21', 'yuv422p', 'yuvj422p', 'yuv444p', 'videotoolbox_vld'
]);

function classifyContainer(formatName, filePath) {
  const formats = new Set(String(formatName || '').toLowerCase().split(',').filter(Boolean));
  const extension = String(filePath || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '';
  if (['mp4', 'm4v', 'mov', 'm4a', '3gp', '3g2', 'mj2'].some(name => formats.has(name))) {
    return { family: 'mp4', mimeType: extension === 'mov' ? 'video/quicktime' : 'video/mp4' };
  }
  // FFmpeg reports the same demuxer alias list for MKV and WebM; the extension
  // is the only reliable way to distinguish those two on-disk containers.
  if (extension === 'webm') {
    return { family: 'webm', mimeType: 'video/webm' };
  }
  if (formats.has('matroska')) return { family: 'matroska', mimeType: 'video/x-matroska' };
  if (formats.has('webm')) return { family: 'webm', mimeType: 'video/webm' };
  return { family: 'other', mimeType: '' };
}

function audioCompatible(info, family) {
  if (!info?.hasAudio) return true;
  const codec = String(info.audioCodec || '').toLowerCase();
  return family === 'mp4' ? MP4_AUDIO_CODECS.has(codec) : WEBM_AUDIO_CODECS.has(codec);
}

function videoCompatible(info, family) {
  if (!info?.hasVideo) return false;
  const codec = String(info.videoCodec || '').toLowerCase();
  const pixelFormat = String(info.videoPixelFormat || '').toLowerCase();
  if (family === 'mp4') return MP4_CODECS.has(codec) && MP4_PIXEL_FORMATS.has(pixelFormat);
  if (family === 'webm') {
    if (!WEBM_VIDEO_CODECS.has(codec) || !WEBM_PIXEL_FORMATS.has(pixelFormat)) return false;
    // Chromium's reliable WebM decode path is VP9 profile 0. 10-bit files are
    // rejected by pixel format above; other profiles are conservatively encoded.
    const profile = String(info.videoProfile || '').toLowerCase();
    return codec !== 'vp9' || !profile || /profile\s*0\b/.test(profile);
  }
  return false;
}

function canUseVideoToolbox(info, capabilities, platform = process.platform) {
  return platform === 'darwin'
    && Boolean(capabilities?.encoders?.has('h264_videotoolbox'))
    && HW_PIXEL_FORMATS.has(String(info?.videoPixelFormat || '').toLowerCase())
    && Number(info?.videoWidth) > 0 && Number(info?.videoHeight) > 0
    && Number(info.videoWidth) <= 4096 && Number(info.videoHeight) <= 4096;
}

function decideVideoStrategy(inputPath, info, capabilities = null) {
  if (!info || !info.hasVideo) {
    return {
      action: 'transcode', outputFormat: 'mp4', extension: 'mp4', mimeType: 'video/mp4',
      hardwareEligible: false, known: false, duration: info?.duration || 0
    };
  }

  const container = classifyContainer(info.formatName, inputPath);
  const duration = Number(info.duration) || 0;
  if ((container.family === 'mp4' || container.family === 'webm')
    && videoCompatible(info, container.family) && audioCompatible(info, container.family)) {
    return {
      action: 'direct', outputFormat: container.family, extension: '', mimeType: container.mimeType,
      hardwareEligible: false, known: true, duration
    };
  }

  // Container-only incompatibility: copy both streams without quality loss.
  for (const family of ['mp4', 'webm']) {
    if (videoCompatible(info, family) && audioCompatible(info, family)) {
      return {
        action: 'remux', outputFormat: family, extension: family, mimeType: family === 'mp4' ? 'video/mp4' : 'video/webm',
        hardwareEligible: false, known: true, duration
      };
    }
  }

  // Video already fits a standard container, but audio does not. Keep every
  // video packet and only encode the selected audio track.
  for (const family of ['mp4', 'webm']) {
    if (videoCompatible(info, family)) {
      return {
        action: 'audio-only', outputFormat: family, extension: family, mimeType: family === 'mp4' ? 'video/mp4' : 'video/webm',
        audioCodec: family === 'mp4' ? 'aac' : 'opus', hardwareEligible: false, known: true, duration
      };
    }
  }

  return {
    action: 'transcode', outputFormat: 'mp4', extension: 'mp4', mimeType: 'video/mp4',
    hardwareEligible: canUseVideoToolbox(info, capabilities), known: true, duration
  };
}

module.exports = {
  decideVideoStrategy, classifyContainer, videoCompatible, audioCompatible, canUseVideoToolbox,
  MP4_PIXEL_FORMATS, WEBM_PIXEL_FORMATS
};
