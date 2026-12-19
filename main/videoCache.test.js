const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { buildVideoCacheKey, createVideoCacheManager } = require('./videoCache');

describe('video cache key', () => {
  const stat = { size: 1024, mtimeMs: 123456 };
  it('is stable for the same source version', () => {
    expect(buildVideoCacheKey('/a/movie.mkv', stat)).toBe(buildVideoCacheKey('/a/movie.mkv', { ...stat }));
  });
  it('changes when source content or location changes', () => {
    const key = buildVideoCacheKey('/a/movie.mkv', stat);
    expect(buildVideoCacheKey('/b/movie.mkv', stat)).not.toBe(key);
    expect(buildVideoCacheKey('/a/movie.mkv', { ...stat, size: 2048 })).not.toBe(key);
    expect(buildVideoCacheKey('/a/movie.mkv', { ...stat, mtimeMs: 999 })).not.toBe(key);
  });
});

describe('video cache manager', () => {
  let directory;

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'lep-video-cache-'));
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await fs.rm(directory, { recursive: true, force: true });
  });

  async function writeCacheFile(name, contents, mtimeMs = Date.now()) {
    const filePath = path.join(directory, name);
    await fs.writeFile(filePath, contents);
    const mtime = new Date(mtimeMs);
    await fs.utimes(filePath, mtime, mtime);
    return filePath;
  }

  async function expectMissing(filePath) {
    await expect(fs.stat(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  }

  it('keeps an oversized protected file', async () => {
    const filePath = await writeCacheFile('protected.mp4', '123456789');
    const manager = createVideoCacheManager({ directory, maxSize: 1 });

    await manager.retain(filePath);
    await manager.cleanup();

    await expect(fs.readFile(filePath, 'utf8')).resolves.toBe('123456789');
  });

  it('includes protected files in the cache size', async () => {
    const protectedPath = await writeCacheFile('protected.mp4', '123456');
    const oldPath = await writeCacheFile('old.mp4', 'abcdef', Date.now() - 10000);
    const manager = createVideoCacheManager({ directory, maxSize: 6 });

    await manager.retain(protectedPath);
    await manager.cleanup();

    await expectMissing(oldPath);
    await expect(fs.readFile(protectedPath, 'utf8')).resolves.toBe('123456');
  });

  it('cleans a file after its last release', async () => {
    const filePath = await writeCacheFile('cache.mp4', '1234');
    const manager = createVideoCacheManager({ directory, maxSize: 0 });

    await manager.retain(filePath);
    manager.release(filePath);
    await manager.cleanup();

    await expectMissing(filePath);
  });

  it('requires every reference to be released and ignores extra releases', async () => {
    const filePath = await writeCacheFile('cache.mp4', '1234');
    const manager = createVideoCacheManager({ directory, maxSize: 0 });

    await manager.retain(filePath);
    await manager.retain(filePath);
    manager.release(filePath);
    await manager.cleanup();
    await expect(fs.readFile(filePath, 'utf8')).resolves.toBe('1234');

    manager.release(filePath);
    manager.release(filePath);
    await manager.retain(filePath);
    await manager.cleanup();
    await expect(fs.readFile(filePath, 'utf8')).resolves.toBe('1234');

    manager.release(filePath);
    await manager.cleanup();
    await expectMissing(filePath);
  });

  it('cleans the oldest files first', async () => {
    const oldPath = await writeCacheFile('old.mp4', 'old!', Date.now() - 20000);
    const newPath = await writeCacheFile('new.mp4', 'new!', Date.now() - 10000);
    const manager = createVideoCacheManager({ directory, maxSize: 4 });

    await manager.cleanup();

    await expectMissing(oldPath);
    await expect(fs.readFile(newPath, 'utf8')).resolves.toBe('new!');
  });

  it('honors retain while cleanup is already running', async () => {
    const filePath = await writeCacheFile('cache.mp4', '1234');
    const manager = createVideoCacheManager({ directory, maxSize: 0 });
    const originalStat = fs.stat.bind(fs);
    let unblockStat;
    const statGate = new Promise((resolve) => { unblockStat = resolve; });
    let markStatStarted;
    const statStarted = new Promise((resolve) => { markStatStarted = resolve; });

    jest.spyOn(fs, 'stat').mockImplementation(async (...args) => {
      const stat = await originalStat(...args);
      if (path.resolve(args[0]) === filePath) {
        markStatStarted();
        await statGate;
      }
      return stat;
    });

    const cleanupPromise = manager.cleanup();
    await statStarted;

    let retainFinished = false;
    const retainPromise = manager.retain(filePath).then(() => {
      retainFinished = true;
    });
    await Promise.resolve();
    const finishedBeforeCleanup = retainFinished;

    unblockStat();
    await Promise.all([cleanupPromise, retainPromise]);

    expect(finishedBeforeCleanup).toBe(false);
    await expect(fs.readFile(filePath, 'utf8')).resolves.toBe('1234');
  });
});
