const crypto = require('crypto');

/** A source change must never reuse a stale transcode or collide with a namesake. */
function buildVideoCacheKey(inputPath, stat) {
  return crypto.createHash('sha256')
    .update(`${inputPath}\0${stat.size}\0${stat.mtimeMs}`)
    .digest('hex')
    .slice(0, 20);
}

module.exports = { buildVideoCacheKey };
