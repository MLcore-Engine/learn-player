const { buildVideoCacheKey } = require('./videoCache');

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
