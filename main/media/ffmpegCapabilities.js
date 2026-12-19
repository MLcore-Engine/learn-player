/** Probe the bundled FFmpeg's encoder list once; no ffprobe/system FFmpeg needed. */
const { spawn } = require('child_process');
const { ffmpegPath } = require('./ffmpegPath');

function parseFfmpegEncoders(stderr) {
  const encoders = new Set();
  for (const line of String(stderr || '').split(/\r?\n/)) {
    const match = /^\s*([A-Z.]+)\s+(\S+)/.exec(line);
    if (match && match[1].includes('V') && match[2] !== '=') encoders.add(match[2]);
  }
  return encoders;
}

function probeEncoderCapabilities({ binary = ffmpegPath, timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn(binary, ['-hide_banner', '-encoders'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (_) { /* ignore */ }
      finish(new Error('读取 FFmpeg 编码器能力超时'));
    }, timeoutMs);
    child.stdout.on('data', chunk => { if (stdout.length < 1024 * 1024) stdout += chunk.toString('utf8'); });
    child.stderr.on('data', chunk => { if (stderr.length < 1024 * 1024) stderr += chunk.toString('utf8'); });
    child.on('error', error => finish(new Error(`无法读取 FFmpeg 编码器能力：${error.message}`)));
    child.on('close', code => {
      const encoders = parseFfmpegEncoders(`${stdout}\n${stderr}`);
      if (code !== 0 || encoders.size === 0) return finish(new Error('无法读取 FFmpeg 编码器列表'));
      finish(null, { encoders });
    });
  });
}

let capabilityPromise = null;
function getFfmpegCapabilities() {
  if (!capabilityPromise) {
    capabilityPromise = probeEncoderCapabilities().catch(error => {
      capabilityPromise = null;
      throw error;
    });
  }
  return capabilityPromise;
}

module.exports = { getFfmpegCapabilities, probeEncoderCapabilities, parseFfmpegEncoders };
