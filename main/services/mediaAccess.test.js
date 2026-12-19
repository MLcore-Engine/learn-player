/** @jest-environment node */
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  authorizeMediaPath,
  isMediaPathAuthorized,
  isMediaPathAuthorizedSync,
  issueMediaToken,
  resolveMediaToken,
  registerGeneratedAudioFile,
  resolveGeneratedAudioFile,
  deleteControlledAudioFile,
  resolveAllowedAudioFile,
  readAllowedAudioFile,
  resetMediaAccess
} = require('./mediaAccess');

let dir;
let storiesDir;
let cacheDir;
let mediaPath;
let audioPath;
const sender = { once: jest.fn(), isDestroyed: () => false };
const otherSender = { once: jest.fn(), isDestroyed: () => false };

beforeEach(() => {
  resetMediaAccess();
  jest.clearAllMocks();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lep-media-access-'));
  storiesDir = path.join(dir, 'stories');
  cacheDir = path.join(dir, 'converted-videos');
  fs.mkdirSync(storiesDir);
  fs.mkdirSync(cacheDir);
  mediaPath = path.join(dir, 'movie.mp4');
  audioPath = path.join(storiesDir, 'tts_123_abc.mp3');
  fs.writeFileSync(mediaPath, 'video');
  fs.writeFileSync(audioPath, 'audio');
});

afterEach(() => {
  resetMediaAccess();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('media authorization', () => {
  it('allows only the selecting sender and legitimate database restores', async () => {
    expect(await isMediaPathAuthorized(mediaPath, sender)).toBe(false);
    await authorizeMediaPath(mediaPath, sender);
    expect(await isMediaPathAuthorized(mediaPath, sender)).toBe(true);
    expect(await isMediaPathAuthorized(mediaPath, otherSender)).toBe(false);

    const restored = path.join(dir, 'restored.mp4');
    fs.writeFileSync(restored, 'video');
    const db = { prepare: () => ({ get: (first, second) => first === restored || second === restored ? {} : undefined }) };
    expect(isMediaPathAuthorizedSync(restored, otherSender, { db })).toBe(true);
  });

  it('allows only controlled transcode filenames inside the cache directory', async () => {
    const transcode = path.join(cacheDir, 'a'.repeat(20) + '.mp4');
    fs.writeFileSync(transcode, 'video');
    expect(isMediaPathAuthorizedSync(transcode, sender, { cacheDir })).toBe(true);
    const arbitraryCacheFile = path.join(cacheDir, 'private.mp4');
    fs.writeFileSync(arbitraryCacheFile, 'video');
    expect(isMediaPathAuthorizedSync(arbitraryCacheFile, sender, { cacheDir })).toBe(false);
  });

  it('binds a random temporary token to one canonical path and expires it', async () => {
    const now = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const token = await issueMediaToken(mediaPath, sender);
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(resolveMediaToken(token).path).toBe(fs.realpathSync(mediaPath));
      expect(resolveMediaToken('wrong')).toBeNull();
      nowSpy.mockReturnValue(now + 9 * 60 * 60 * 1000);
      expect(resolveMediaToken(token)).toBeNull();
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe('story audio path restrictions', () => {
  it('requires a matching generation record for new story registration', () => {
    expect(() => resolveGeneratedAudioFile(audioPath, { storiesDir })).toThrow('不是本次应用生成');
    registerGeneratedAudioFile(audioPath, { storiesDir });
    expect(resolveGeneratedAudioFile(audioPath, { storiesDir }).path).toBe(fs.realpathSync(audioPath));

    fs.writeFileSync(audioPath, 'replacement');
    expect(() => resolveGeneratedAudioFile(audioPath, { storiesDir })).toThrow('不是本次应用生成');
  });

  it('deletes only controlled TTS files and never follows symlinks', () => {
    const outside = path.join(dir, 'tts_124_outside.mp3');
    const arbitrary = path.join(storiesDir, 'private.mp3');
    const nestedDir = path.join(storiesDir, 'nested');
    const nested = path.join(nestedDir, 'tts_124_nested.mp3');
    fs.mkdirSync(nestedDir);
    fs.writeFileSync(outside, 'outside');
    fs.writeFileSync(arbitrary, 'private');
    fs.writeFileSync(nested, 'nested');
    expect(() => deleteControlledAudioFile(outside, { storiesDir })).toThrow();
    expect(() => deleteControlledAudioFile(arbitrary, { storiesDir })).toThrow();
    expect(() => deleteControlledAudioFile(nested, { storiesDir })).toThrow();
    expect(fs.existsSync(outside)).toBe(true);
    expect(fs.existsSync(arbitrary)).toBe(true);
    expect(fs.existsSync(nested)).toBe(true);

    const link = path.join(storiesDir, 'tts_124_link.mp3');
    fs.symlinkSync(outside, link);
    expect(() => deleteControlledAudioFile(link, { storiesDir })).toThrow('符号链接');
    expect(fs.existsSync(outside)).toBe(true);

    deleteControlledAudioFile(audioPath, { storiesDir });
    expect(fs.existsSync(audioPath)).toBe(false);
  });

  it('reads app-generated audio in the controlled stories directory', async () => {
    await expect(resolveAllowedAudioFile(audioPath, { storiesDir })).resolves.toMatchObject({ path: fs.realpathSync(audioPath) });
    const result = await readAllowedAudioFile(audioPath, { storiesDir });
    expect(result.buffer.toString()).toBe('audio');
  });

  it('rejects traversal, arbitrary files, and symlinks even with audio extensions', async () => {
    const secret = path.join(dir, 'secret.mp3');
    fs.writeFileSync(secret, 'secret');
    await expect(resolveAllowedAudioFile(secret, { storiesDir })).rejects.toThrow('只能读取');
    await expect(resolveAllowedAudioFile(path.join(storiesDir, '..', 'secret.mp3'), { storiesDir })).rejects.toThrow('只能读取');

    const link = path.join(storiesDir, 'tts_124_link.mp3');
    fs.symlinkSync(secret, link);
    await expect(resolveAllowedAudioFile(link, { storiesDir })).rejects.toThrow('符号链接');

    const linkedDir = path.join(dir, 'linked-dir');
    fs.symlinkSync(dir, linkedDir, 'dir');
    await expect(resolveAllowedAudioFile(path.join(linkedDir, 'secret.mp3'), { storiesDir })).rejects.toThrow('目录链接');
  });

  it('accepts a non-symlink audio file only when its exact path is registered in stories', async () => {
    const registered = path.join(dir, 'registered.mp3');
    fs.writeFileSync(registered, 'audio');
    const db = { prepare: () => ({ get: (first, second) => first === registered || second === registered ? {} : undefined }) };
    await expect(resolveAllowedAudioFile(registered, { db, storiesDir })).resolves.toMatchObject({ path: fs.realpathSync(registered) });
    await expect(resolveAllowedAudioFile(registered, { storiesDir })).rejects.toThrow('只能读取');

    const text = path.join(dir, 'registered.txt');
    fs.writeFileSync(text, 'not audio');
    const textDb = { prepare: () => ({ get: () => ({}) }) };
    await expect(resolveAllowedAudioFile(text, { db: textDb, storiesDir })).rejects.toThrow('不支持的文件类型');
  });
});
