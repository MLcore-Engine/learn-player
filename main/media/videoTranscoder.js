/**
 * FFmpeg execution for prepared video paths.
 *
 * Every attempt writes a .part file and is probed before the caller atomically
 * renames it. Stream maps are explicit: one real video (never attached pic),
 * the default/first audio track, and no data/attachment/subtitle streams.
 */
const fs = require('fs');
const path = require('path');
const { ffmpeg } = require('./ffmpeg');
const { probeMedia } = require('../mediaProbe');
const { MP4_PIXEL_FORMATS, WEBM_PIXEL_FORMATS } = require('./videoStrategy');

function parseTimemark(timemark) {
  const match = /^([0-9]+):([0-9]+):([0-9.]+)$/.exec(timemark || '');
  if (!match) return undefined;
  const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  return Number.isFinite(seconds) ? seconds : undefined;
}

function hardwareBitrateK(info) {
  const width = Number(info?.videoWidth) || 1920;
  const height = Number(info?.videoHeight) || 1080;
  const fps = Number(info?.videoFps) || 25;
  // VideoToolbox in the bundled FFmpeg 4.4 has no CRF option. A pixel/frame
  // budget keeps detailed lecture slides readable without an unbounded bitrate.
  const bitsPerFrameBudget = Math.max(1500000, Math.min(24000000, Math.round(width * height * fps * 0.12)));
  return Math.round(bitsPerFrameBudget / 1000);
}

function audioBitrateK(info) {
  const channels = Number(info?.audioChannels) || 2;
  return channels > 2 ? 320 : 192;
}

function streamMaps(info) {
  if (!info?.streams) return ['-map', '0:v:0', '-map', '0:a:0?'];
  const maps = ['-map', `0:${info.videoStream?.index ?? 0}`];
  if (info.hasAudio) maps.push('-map', `0:${info.audioStream?.index}`);
  return maps;
}

function videoFilters(info, force8Bit) {
  const filters = [];
  const pixelFormat = String(info?.videoPixelFormat || '').toLowerCase();
  if (force8Bit || (pixelFormat && pixelFormat !== 'yuv420p' && pixelFormat !== 'yuvj420p')) {
    filters.push('format=yuv420p');
  }
  const width = Number(info?.videoWidth) || 0;
  const height = Number(info?.videoHeight) || 0;
  if (width > 0 && height > 0 && (width % 2 || height % 2)) {
    // H.264 yuv420p requires even dimensions. Change at most one pixel per axis;
    // never upscale or resize normal learning videos.
    filters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  }
  return filters;
}

function audioEncoderFor(codec) {
  // FFmpeg 4.4 marks the native Opus encoder experimental; the bundled libopus
  // encoder produces the same standard `opus` stream without -strict -2.
  return codec === 'opus' ? 'libopus' : codec;
}

function buildCommand({ inputPath, partialPath, info, strategy, encoder }) {
  const command = ffmpeg(inputPath)
    .inputOptions(['-hide_banner', '-nostdin'])
    .outputOptions(['-map_metadata', '0', '-map_chapters', '-1', '-sn', '-dn', ...streamMaps(info)])
    .output(partialPath)
    .format(strategy.outputFormat);

  if (strategy.action === 'remux') {
    command.outputOptions(['-c:v', 'copy']);
    if (!info || info.hasAudio || !info.streams) command.outputOptions('-c:a', 'copy');
  } else if (strategy.action === 'audio-only') {
    command.outputOptions(['-c:v', 'copy', '-c:a', audioEncoderFor(strategy.audioCodec), '-b:a', `${audioBitrateK(info)}k`]);
  } else {
    const filters = videoFilters(info, true);
    if (filters.length) command.videoFilters(filters);
    command.outputOptions(['-c:v', encoder, '-pix_fmt', 'yuv420p', '-vsync', '0']);
    if (encoder === 'h264_videotoolbox') {
      command.outputOptions(['-profile:v', 'high', '-b:v', `${hardwareBitrateK(info)}k`]);
    } else {
      command.outputOptions(['-preset', 'veryfast', '-crf', '28', '-profile:v', 'high', '-threads', '0']);
    }
    if (info?.hasAudio || !info?.streams) {
      command.outputOptions(['-c:a', 'aac', '-b:a', `${audioBitrateK(info)}k`]);
    }
  }

  if (strategy.outputFormat === 'mp4') command.outputOptions('-movflags', '+faststart');
  return command;
}

function validateOutput(outputInfo, sourceInfo, strategy) {
  if (!outputInfo?.hasVideo || !Number(outputInfo.videoWidth) || !Number(outputInfo.videoHeight)) {
    throw new Error('输出缺少可播放的视频流');
  }
  const expectedVideo = strategy.action === 'transcode' ? 'h264' : String(sourceInfo?.videoCodec || '').toLowerCase();
  if (expectedVideo && outputInfo.videoCodec !== expectedVideo) {
    throw new Error(`输出视频编码不符合预期：${outputInfo.videoCodec} != ${expectedVideo}`);
  }
  const pixelFormats = strategy.outputFormat === 'mp4' ? MP4_PIXEL_FORMATS : WEBM_PIXEL_FORMATS;
  if (!pixelFormats.has(outputInfo.videoPixelFormat)) {
    throw new Error(`输出像素格式不兼容：${outputInfo.videoPixelFormat}`);
  }
  if (strategy.action === 'transcode' && outputInfo.hasAudio && outputInfo.audioCodec !== 'aac') {
    throw new Error('输出音频编码不符合预期');
  }
  if (strategy.action === 'audio-only' && outputInfo.audioCodec !== strategy.audioCodec) {
    throw new Error('输出音频编码不符合预期');
  }
  if (strategy.known && sourceInfo?.hasAudio && !outputInfo.hasAudio) {
    throw new Error('输出丢失了音频流');
  }
  if (strategy.known && sourceInfo && !sourceInfo.hasAudio && outputInfo.hasAudio) {
    throw new Error('无音轨源视频意外生成了音频');
  }
  const sourceDuration = Number(sourceInfo?.duration) || 0;
  const outputDuration = Number(outputInfo?.duration) || 0;
  if (strategy.known && sourceDuration > 0 && outputDuration > 0) {
    const tolerance = Math.max(0.5, Math.min(2, sourceDuration * 0.02));
    if (Math.abs(sourceDuration - outputDuration) > tolerance) {
      throw new Error('输出时长与源视频不一致');
    }
  }
}

function runAttempt({ inputPath, partialPath, info, strategy, encoder, onProgress }) {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const command = buildCommand({ inputPath, partialPath, info, strategy, encoder });
    command
      .on('progress', progress => {
        const seconds = parseTimemark(progress.timemark);
        const percent = typeof seconds === 'number' && strategy.duration > 0
          ? Math.min(99, Math.max(0, seconds / strategy.duration * 100)) : undefined;
        try {
          onProgress?.({
            phase: strategy.action, encoder, percent, timemark: progress.timemark,
            fps: progress.currentFps, processedSeconds: seconds
          });
        } catch (_) { /* progress must not break conversion */ }
      })
      .on('error', (error, _stdout, stderrText) => {
        const detail = String(stderrText || stderr || '').trim().split(/\r?\n/).filter(Boolean).pop();
        reject(new Error(`${error.message}${detail ? `：${detail.slice(0, 500)}` : ''}`));
      })
      .on('end', async () => {
        try {
          const outputInfo = await probeMedia(partialPath);
          validateOutput(outputInfo, info, strategy);
          resolve(outputInfo);
        } catch (error) {
          reject(error);
        }
      })
      .run();
    command.stderr?.on('data', chunk => {
      if (stderr.length < 64 * 1024) stderr += chunk.toString('utf8');
    });
  });
}

function outputPathForFormat(outputPath, format) {
  const extension = path.extname(outputPath);
  return extension ? outputPath.slice(0, -extension.length) + `.${format}` : `${outputPath}.${format}`;
}

async function transcodeVideo({ inputPath, outputPath, info, strategy, onProgress }) {
  const attempts = [];
  if (strategy.action !== 'transcode') {
    attempts.push({ action: strategy.action, encoder: strategy.action === 'remux' ? 'copy' : audioEncoderFor(strategy.audioCodec) });
  }
  // Prefer the original, fast software encoder for required full encoding.
  // Measured on Apple Silicon, the bundled FFmpeg's VideoToolbox encoder was
  // slower for representative 720p and 1080p clips. Keep it as a fallback on
  // compatible systems instead of introducing a default speed regression.
  // A failed WebM optimization changes extension to MP4;
  // the caller reserves both possible cache paths before starting the task.
  attempts.push({ action: 'transcode', encoder: 'libx264', outputFormat: 'mp4' });
  if (strategy.action === 'transcode' && strategy.hardwareEligible) {
    attempts.push({ action: 'transcode', encoder: 'h264_videotoolbox', outputFormat: 'mp4' });
  }

  let lastError = null;
  for (let index = 0; index < attempts.length; index++) {
    const attempt = attempts[index];
    const attemptStrategy = attempt.outputFormat
      ? { ...strategy, action: attempt.action, outputFormat: attempt.outputFormat, extension: attempt.outputFormat, mimeType: 'video/mp4' }
      : { ...strategy, action: attempt.action };
    const attemptOutputPath = outputPathForFormat(outputPath, attemptStrategy.outputFormat);
    const partialPath = `${attemptOutputPath}.part`;
    await fs.promises.rm(partialPath, { force: true });
    try {
      onProgress?.({ phase: attempt.action, encoder: attempt.encoder, percent: 0 });
      const outputInfo = await runAttempt({ inputPath, partialPath, info, strategy: attemptStrategy, encoder: attempt.encoder, onProgress });
      return {
        ...outputInfo, strategy: attempt.action, encoder: attempt.encoder,
        outputPath: attemptOutputPath, outputFormat: attemptStrategy.outputFormat, partialPath
      };
    } catch (error) {
      lastError = error;
      await fs.promises.rm(partialPath, { force: true }).catch(() => {});
      if (index === attempts.length - 1) break;
      try {
        onProgress?.({
          phase: 'fallback', percent: 0, encoder: attempts[index + 1].encoder,
          message: `${attempt.encoder} 路径失败，回退到 ${attempts[index + 1].encoder}`
        });
      } catch (_) { /* ignore */ }
    }
  }
  throw new Error(`视频处理失败：${lastError?.message || '未知 FFmpeg 错误'}`);
}

module.exports = {
  transcodeVideo, validateOutput, parseTimemark, hardwareBitrateK, audioBitrateK, streamMaps, videoFilters, audioEncoderFor, outputPathForFormat
};
