const crypto = require('crypto');
const fs = require('fs').promises;
const path = require('path');

/** Source changes or an encoder-quality upgrade must never reuse a stale transcode. */
function buildVideoCacheKey(inputPath, stat) {
  return crypto.createHash('sha256')
    .update(`quality-v2\0${inputPath}\0${stat.size}\0${stat.mtimeMs}`)
    .digest('hex')
    .slice(0, 20);
}

function createVideoCacheManager({ directory, maxSize }) {
  const root = path.resolve(directory);
  const references = new Map();
  let cleanupQueue = Promise.resolve();

  async function retain(filePath) {
    const resolvedPath = path.resolve(filePath);
    references.set(resolvedPath, (references.get(resolvedPath) || 0) + 1);
    await cleanupQueue;
  }

  function release(filePath) {
    const resolvedPath = path.resolve(filePath);
    const count = references.get(resolvedPath);
    if (!count) return;
    if (count === 1) references.delete(resolvedPath);
    else references.set(resolvedPath, count - 1);
  }

  async function runCleanup() {
    let entries;
    try {
      entries = await fs.readdir(root, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }

    const files = [];
    let totalSize = 0;
    for (const entry of entries) {
      if (entry.name.endsWith('.part') || entry.isDirectory()) continue;
      const filePath = path.resolve(root, entry.name);
      let stat;
      try {
        stat = await fs.stat(filePath);
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      if (stat.isDirectory()) continue;
      files.push({ filePath, size: stat.size, mtimeMs: stat.mtimeMs });
      totalSize += stat.size;
    }

    const candidates = files
      .filter(({ filePath }) => !references.has(filePath))
      .sort((a, b) => a.mtimeMs - b.mtimeMs);

    for (const candidate of candidates) {
      if (totalSize <= maxSize) break;
      if (references.has(candidate.filePath)) continue;
      try {
        await fs.unlink(candidate.filePath);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      totalSize -= candidate.size;
    }
  }

  function cleanup() {
    const result = cleanupQueue.then(runCleanup);
    cleanupQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  return { retain, release, cleanup };
}

module.exports = { buildVideoCacheKey, createVideoCacheManager };
