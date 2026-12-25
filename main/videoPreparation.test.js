/** @jest-environment node */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

jest.mock('electron', () => ({ app: { getPath: () => require('os').tmpdir(), on: () => {} } }));
jest.mock('axios', () => ({ post: jest.fn() }));

const { ffmpegPath } = require('./media/ffmpegPath');
const { probeMedia } = require('./mediaProbe');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lep-prepare-test-'));
const mockTmp = jest.spyOn(os, 'tmpdir').mockReturnValue(directory);
const { registerIpcHandlers } = require('./ipc');
const { authorizeMediaPath } = require('./services/mediaAccess');
mockTmp.mockRestore();

afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));

it('returns an existing converted file even when that single file exceeds the cache limit', async () => {
  const handlers = new Map();
  const state = { db: null, mainWindow: null };
  registerIpcHandlers({
    app: { getPath: () => directory }, ipcMain: { handle: (name, handler) => handlers.set(name, handler), on: () => {} },
    store: { get: () => undefined }, state
  });
  const source = path.join(directory, 'source.avi');
  execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:r=12:d=1', '-c:v', 'mpeg4', '-an', source]);
  const originalStat = fs.promises.stat.bind(fs.promises);
  const stat = jest.spyOn(fs.promises, 'stat').mockImplementation(async (...args) => {
    const result = await originalStat(...args);
    if (String(args[0]).startsWith(path.join(directory, 'converted-videos')) && String(args[0]).endsWith('.mp4')) {
      return { size: 2 * 1024 * 1024 * 1024, mtimeMs: result.mtimeMs, isFile: () => true, isDirectory: () => false };
    }
    return result;
  });
  const sender = { send: jest.fn(), once: jest.fn(), isDestroyed: () => false };
  state.mainWindow = { webContents: sender };
  try {
    await authorizeMediaPath(source, sender);
    const result = await handlers.get('prepareVideo')({ sender }, source);
    expect(result).toMatchObject({ success: true, converted: true });
    expect(result.cacheLeaseId).toBeTruthy();
    expect(fs.existsSync(result.path)).toBe(true);
    await handlers.get('cleanupVideoCache')({ sender });
    expect(fs.existsSync(result.path)).toBe(true);
    const direct = await handlers.get('prepareVideo')({ sender }, result.path);
    expect(direct).toMatchObject({ success: true, converted: false, path: result.path });
    expect(direct.cacheLeaseId).toBeTruthy();
    await handlers.get('releaseVideoCache')({ sender }, result.cacheLeaseId);
    expect(fs.existsSync(result.path)).toBe(true);
    await handlers.get('releaseVideoCache')({ sender }, direct.cacheLeaseId);
    expect(fs.existsSync(result.path)).toBe(false);
  } finally { stat.mockRestore(); }
}, 30000);

it('rejects an arbitrary path that was not selected or restored', async () => {
  const handlers = new Map();
  const state = { db: null, mainWindow: null };
  registerIpcHandlers({
    app: { getPath: () => directory }, ipcMain: { handle: (name, handler) => handlers.set(name, handler), on: () => {} },
    store: { get: () => undefined }, state
  });
  const sender = { send: jest.fn(), once: jest.fn(), isDestroyed: () => false };
  state.mainWindow = { webContents: sender };
  const arbitrary = path.join(directory, 'private.mp4');
  fs.writeFileSync(arbitrary, 'private');
  const result = await handlers.get('prepareVideo')({ sender }, arbitrary);
  expect(result).toMatchObject({ success: false });
  expect(result.error).toContain('未授权');
});

function setupPreparation() {
  const handlers = new Map();
  const state = { db: null, mainWindow: null };
  registerIpcHandlers({
    app: { getPath: () => directory }, ipcMain: { handle: (name, handler) => handlers.set(name, handler), on: () => {} },
    store: { get: () => undefined }, state
  });
  const sender = { send: jest.fn(), once: jest.fn(), isDestroyed: () => false };
  state.mainWindow = { webContents: sender };
  return { handlers, sender };
}

function makeVideo(name, { videoCodec = 'libx264', audioCodec = 'aac', pixelFormat = 'yuv420p', container = null } = {}) {
  const output = path.join(directory, name);
  const args = ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:r=12:d=1'];
  if (audioCodec) args.push('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1');
  args.push('-c:v', videoCodec, '-pix_fmt', pixelFormat);
  if (videoCodec === 'libx264') args.push('-preset', 'ultrafast', '-crf', '18');
  if (videoCodec === 'libvpx-vp9') args.push('-deadline', 'realtime', '-cpu-used', '8', '-b:v', '100k');
  if (audioCodec) args.push('-c:a', audioCodec, '-b:a', '96k');
  args.push('-shortest');
  if (container) args.push('-f', container);
  execFileSync(ffmpegPath, [...args, output]);
  return output;
}

it('directly plays a standard WebM VP9/Opus file without conversion', async () => {
  const { handlers, sender } = setupPreparation();
  const source = makeVideo('direct.webm', { videoCodec: 'libvpx-vp9', audioCodec: 'libopus', container: 'webm' });
  await authorizeMediaPath(source, sender);
  const result = await handlers.get('prepareVideo')({ sender }, source);
  expect(result).toMatchObject({ success: true, converted: false, path: source, strategy: 'direct', mimeType: 'video/webm' });
  expect(result.cacheLeaseId).toBeUndefined();
}, 30000);

it('remuxes MKV H.264/AAC to MP4 and reuses the completed cache without another source probe', async () => {
  const { handlers, sender } = setupPreparation();
  const source = makeVideo('remux.mkv', { container: 'matroska' });
  await authorizeMediaPath(source, sender);
  const first = await handlers.get('prepareVideo')({ sender }, source);
  expect(first).toMatchObject({ success: true, converted: true, strategy: 'remux', mimeType: 'video/mp4' });
  expect(first.path).toMatch(/\.mp4$/);
  const output = await probeMedia(first.path);
  expect(output).toMatchObject({ videoCodec: 'h264', audioCodec: 'aac', videoPixelFormat: 'yuv420p' });
  expect(output.duration).toBeCloseTo(1, 1);

  const second = await handlers.get('prepareVideo')({ sender }, source);
  expect(second).toMatchObject({ success: true, path: first.path, strategy: 'cached', cached: true });
  await handlers.get('releaseVideoCache')({ sender }, first.cacheLeaseId);
  await handlers.get('releaseVideoCache')({ sender }, second.cacheLeaseId);
}, 30000);

it('only re-encodes incompatible audio while retaining H.264 video', async () => {
  const { handlers, sender } = setupPreparation();
  const source = makeVideo('audio-only.mp4', { audioCodec: 'libmp3lame' });
  await authorizeMediaPath(source, sender);
  const result = await handlers.get('prepareVideo')({ sender }, source);
  expect(result).toMatchObject({ success: true, converted: true, strategy: 'audio-only', encoder: 'aac' });
  const output = await probeMedia(result.path);
  expect(output).toMatchObject({ videoCodec: 'h264', audioCodec: 'aac', videoPixelFormat: 'yuv420p' });
  await handlers.get('releaseVideoCache')({ sender }, result.cacheLeaseId);
}, 30000);

it('stream-copies VP9 video into WebM while converting only incompatible AAC audio', async () => {
  const { handlers, sender } = setupPreparation();
  const source = makeVideo('vp9-aac.mp4', { videoCodec: 'libvpx-vp9', audioCodec: 'aac' });
  await authorizeMediaPath(source, sender);
  const result = await handlers.get('prepareVideo')({ sender }, source);
  expect(result).toMatchObject({
    success: true, converted: true, strategy: 'audio-only', encoder: 'libopus', mimeType: 'video/webm'
  });
  expect(result.path).toMatch(/\.webm$/);
  const output = await probeMedia(result.path);
  expect(output).toMatchObject({ videoCodec: 'vp9', audioCodec: 'opus', videoPixelFormat: 'yuv420p' });
  await handlers.get('releaseVideoCache')({ sender }, result.cacheLeaseId);
}, 30000);

it('converts incompatible 10-bit H.264 to browser-safe 8-bit H.264', async () => {
  const { handlers, sender } = setupPreparation();
  const source = makeVideo('ten-bit.mkv', { pixelFormat: 'yuv420p10le', container: 'matroska' });
  await authorizeMediaPath(source, sender);
  const result = await handlers.get('prepareVideo')({ sender }, source);
  expect(result).toMatchObject({ success: true, converted: true, strategy: 'transcode', encoder: 'libx264' });
  const output = await probeMedia(result.path);
  expect(output).toMatchObject({ videoCodec: 'h264', audioCodec: 'aac', videoPixelFormat: 'yuv420p' });
  await handlers.get('releaseVideoCache')({ sender }, result.cacheLeaseId);
}, 30000);

it('rejects a file with audio but no real video instead of producing a black screen', async () => {
  const { handlers, sender } = setupPreparation();
  const source = path.join(directory, 'audio-only-no-video.mp4');
  execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=duration=1', '-c:a', 'aac', source]);
  await authorizeMediaPath(source, sender);
  const result = await handlers.get('prepareVideo')({ sender }, source);
  expect(result).toMatchObject({ success: false });
  expect(result.error).toContain('未找到可播放的视频流');
}, 30000);

it('coalesces concurrent preparation of the same source and keeps both cache leases valid', async () => {
  const { handlers, sender } = setupPreparation();
  const source = makeVideo('concurrent.avi', { videoCodec: 'mpeg4', audioCodec: null, container: 'avi' });
  await authorizeMediaPath(source, sender);
  const [first, second] = await Promise.all([
    handlers.get('prepareVideo')({ sender }, source),
    handlers.get('prepareVideo')({ sender }, source)
  ]);
  expect(first).toMatchObject({ success: true, converted: true, strategy: 'transcode' });
  expect(second).toMatchObject({ success: true, converted: true, strategy: 'transcode' });
  expect(second.path).toBe(first.path);
  expect(second.cacheLeaseId).not.toBe(first.cacheLeaseId);
  expect(fs.existsSync(first.path)).toBe(true);
  await handlers.get('releaseVideoCache')({ sender }, first.cacheLeaseId);
  expect(fs.existsSync(first.path)).toBe(true);
  await handlers.get('releaseVideoCache')({ sender }, second.cacheLeaseId);
}, 30000);
