/**
 * Media probing without ffprobe.
 *
 * The bundled @ffmpeg-installer ships an `ffmpeg` binary only — there is no
 * `ffprobe`. Calling `ffmpeg.ffprobe()` therefore always fails ("Unrecognized
 * option 'show_streams'"), which previously made every video look unplayable
 * and forced a full transcode on open. We probe by running `ffmpeg -i <file>`
 * and parsing its stderr banner instead.
 */
const { spawn } = require('child_process');
const { ffmpegPath } = require('./media/ffmpegPath');

const DURATION_RE = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/;
const INPUT_RE = /Input #0,\s*([^\s]+(?:,[^\s]+)*)\s*,/;
const VIDEO_RE = /Stream #\d+:\d+[^\n]*?: Video:\s*([A-Za-z0-9_]+)/;
const AUDIO_RE = /Stream #\d+:\d+[^\n]*?: Audio:\s*([A-Za-z0-9_]+)/;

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

  const video = VIDEO_RE.exec(text);
  if (video) {
    info.videoCodec = video[1].toLowerCase();
    info.hasVideo = true;
  }

  const audio = AUDIO_RE.exec(text);
  if (audio) {
    info.audioCodec = audio[1].toLowerCase();
    info.hasAudio = true;
  }

  return info;
}

/**
 * Runs `ffmpeg -hide_banner -i <file>` (which exits non-zero because no output
 * is requested) and parses the stream banner from stderr.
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

    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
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

module.exports = { probeMedia, parseFfmpegBanner };
