/**
 * Media probing without ffprobe.
 *
 * @ffmpeg-installer ships an `ffmpeg` binary only. Run `ffmpeg -i <file>` and
 * parse its stderr banner; the non-zero exit status is expected without an
 * output file. Keep every stream so callers can explicitly map the real video
 * and the preferred audio track instead of accidentally selecting cover art.
 */
const path = require('path');
const { spawn } = require('child_process');
const { ffmpegPath } = require('./media/ffmpegPath');

const DURATION_RE = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/;
const INPUT_RE = /Input #0,\s*([^\s]+(?:,[^\s]+)*)\s*,/;
const STREAM_RE = /^\s*Stream #(\d+):(\d+)(?:\[[^\]]+\])?(?:\(([^)]*)\))?:\s*(Video|Audio|Subtitle|Data|Attachment):\s*([A-Za-z0-9_]+)(.*)$/;
const PIXEL_FORMAT_RE = /,\s*((?:yuvj?|nv|rgb|gbr|gray|bgr|0uv|uyvy|yvyu|yuva|xyz|videotoolbox)[a-zA-Z0-9_]*)(?:\([^)]*\))?/i;
const DIMENSIONS_RE = /(?:^|[,\s])(\d{1,5})x(\d{1,5})(?=[,\s]|\[|$)/;
const FPS_RE = /([\d.]+)\s+fps/;
const TBR_RE = /([\d.]+)\s+tbr/;
const BITRATE_RE = /([\d.]+)\s*([kM])\s*b\/s/i;
const ROTATION_RE = /displaymatrix:\s*rotation of\s*(-?[\d.]+)\s*degrees/i;
const IMAGE_VIDEO_CODECS = new Set(['mjpeg', 'png', 'jpeg', 'jpegls', 'bmp', 'webp', 'tiff']);

function parseBitrate(details) {
  const match = BITRATE_RE.exec(details || '');
  if (!match) return 0;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value * (match[2].toLowerCase() === 'm' ? 1000000 : 1000) : 0;
}

/** Pure parser so it can be unit tested without spawning anything. */
function parseFfmpegBanner(stderr) {
  const text = typeof stderr === 'string' ? stderr : '';
  const info = {
    duration: 0,
    formatName: '',
    videoCodec: '',
    audioCodec: '',
    hasVideo: false,
    hasAudio: false
  };

  const duration = DURATION_RE.exec(text);
  if (duration) {
    const hours = Number(duration[1]);
    const minutes = Number(duration[2]);
    const seconds = Number(duration[3]);
    if (Number.isFinite(hours + minutes + seconds)) {
      info.duration = hours * 3600 + minutes * 60 + seconds;
    }
  }

  const input = INPUT_RE.exec(text);
  if (input) info.formatName = input[1].toLowerCase();

  const streams = [];
  let currentStream = null;
  for (const line of text.split(/\r?\n/)) {
    const stream = STREAM_RE.exec(line);
    if (stream) {
      const details = stream[6] || '';
      const parsed = {
        index: Number(stream[2]),
        program: Number(stream[1]),
        type: stream[4].toLowerCase(),
        codec: stream[5].toLowerCase(),
        language: stream[3] || '',
        isDefault: /\(default\)/i.test(details),
        isAttachedPic: /attached pic/i.test(details),
        rotation: 0,
        pixelFormat: '',
        width: 0,
        height: 0,
        fps: 0,
        bitrate: 0,
        profile: '',
        sampleRate: 0,
        channels: 0,
        channelLayout: ''
      };
      if (parsed.type === 'video') {
        const pixel = PIXEL_FORMAT_RE.exec(details);
        if (pixel) parsed.pixelFormat = pixel[1].toLowerCase();
        const dimensions = DIMENSIONS_RE.exec(details);
        if (dimensions) {
          parsed.width = Number(dimensions[1]);
          parsed.height = Number(dimensions[2]);
        }
        const fps = FPS_RE.exec(details) || TBR_RE.exec(details);
        if (fps) parsed.fps = Number(fps[1]);
        parsed.bitrate = parseBitrate(details);
        const profile = /\s\(([^)]+)\)/.exec(details);
        if (profile) parsed.profile = profile[1];
      } else if (parsed.type === 'audio') {
        const audio = /,\s*(\d+)\s*Hz(?:,\s*([^,]+))?/.exec(details);
        if (audio) {
          parsed.sampleRate = Number(audio[1]);
          parsed.channelLayout = (audio[2] || '').trim();
          const layout = parsed.channelLayout;
          const channels = /^(\d)(?:\.(\d))?/.exec(layout);
          if (channels) parsed.channels = Number(channels[1]) + Number(channels[2] || 0);
          else if (/^mono$/i.test(layout)) parsed.channels = 1;
          else if (/^stereo$/i.test(layout)) parsed.channels = 2;
        }
        parsed.bitrate = parseBitrate(details);
      }
      streams.push(parsed);
      currentStream = parsed;
      continue;
    }
    const rotation = currentStream && ROTATION_RE.exec(line);
    if (rotation) {
      currentStream.rotation = Number(rotation[1]);
      continue;
    }
    if (currentStream && /DISPOSITION:/i.test(line)) {
      if (/attached pic/i.test(line)) currentStream.isAttachedPic = true;
      if (/default/i.test(line)) currentStream.isDefault = true;
    }
  }

  // Cover art can precede the actual video. Never use an attached picture as
  // the playback stream, even when it is the only Video: line in the banner.
  const videos = streams.filter(stream => stream.type === 'video' && !stream.isAttachedPic
    && !IMAGE_VIDEO_CODECS.has(stream.codec));
  const audios = streams.filter(stream => stream.type === 'audio');
  const video = videos[0] || null;
  const audio = audios.find(stream => stream.isDefault) || audios[0] || null;

  if (video) {
    info.hasVideo = true;
    info.videoCodec = video.codec;
  }
  if (audio) {
    info.hasAudio = true;
    info.audioCodec = audio.codec;
  }

  // Preserve the original empty shape for junk banners and older callers.
  if (streams.length > 0) {
    info.streams = streams;
    info.videoStream = video;
    info.audioStream = audio;
    info.videoPixelFormat = video?.pixelFormat || '';
    info.videoWidth = video?.width || 0;
    info.videoHeight = video?.height || 0;
    info.videoFps = video?.fps || 0;
    info.videoBitrate = video?.bitrate || 0;
    info.videoProfile = video?.profile || '';
    info.audioSampleRate = audio?.sampleRate || 0;
    info.audioChannels = audio?.channels || 0;
    info.audioChannelLayout = audio?.channelLayout || '';
    info.subtitleCount = streams.filter(stream => stream.type === 'subtitle').length;
    info.attachmentCount = streams.filter(stream => stream.type === 'attachment' || stream.isAttachedPic).length;
  }

  return info;
}

/**
 * Runs `ffmpeg -hide_banner -nostdin -i <file>` and parses the stream banner.
 */
function probeMedia(filePath, { timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    let stderr = '';
    let settled = false;
    const child = spawn(ffmpegPath, ['-hide_banner', '-nostdin', '-i', filePath], {
      stdio: ['ignore', 'ignore', 'pipe']
    });

    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };

    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (_) { /* ignore */ }
      finish(new Error('读取视频信息超时'));
    }, timeoutMs);

    child.stderr.on('data', (chunk) => {
      // Banners are small. Do not let a malformed file grow memory without bound.
      if (stderr.length < 1024 * 1024) stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => finish(new Error(`无法读取视频信息：${error.message}`)));
    child.on('close', () => {
      const info = parseFfmpegBanner(stderr);
      // ffmpeg always exits non-zero here; only an unparsable banner is an error.
      if (!info.hasVideo && !info.hasAudio && !info.duration) {
        return finish(new Error('无法读取视频信息：未识别到音视频流'));
      }
      finish(null, info);
    });
  });
}

/** Coalesce concurrent probes and reuse successful results for a file version. */
function createMediaProbeCache({ maxEntries = 64, ttlMs = 10 * 60 * 1000, probe = probeMedia } = {}) {
  const entries = new Map();

  function get(filePath, stat) {
    const key = `${path.resolve(filePath)}\0${stat.size}\0${stat.mtimeMs}`;
    const existing = entries.get(key);
    if (existing && (existing.pending || existing.expiresAt > Date.now())) {
      // Refresh LRU order without extending the lifetime of a completed probe.
      entries.delete(key);
      entries.set(key, existing);
      return existing.promise;
    }
    entries.delete(key);

    const entry = { promise: null, expiresAt: 0, pending: true };
    entry.promise = Promise.resolve().then(() => probe(filePath)).then(info => {
      entry.pending = false;
      entry.expiresAt = Date.now() + ttlMs;
      return info;
    }, error => {
      if (entries.get(key) === entry) entries.delete(key);
      throw error;
    });
    entries.set(key, entry);
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    return entry.promise;
  }

  return { get };
}

module.exports = { probeMedia, parseFfmpegBanner, createMediaProbeCache };
