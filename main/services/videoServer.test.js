/** @jest-environment node */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { issueMediaToken } = require('./mediaAccess');
const {
  handleRequest,
  parseRange,
  resetServer,
  startVideoServer,
  getVideoServerPort,
  getVideoServerError
} = require('./videoServer');

const sender = { once: jest.fn(), isDestroyed: () => false };
const urlFor = async (filePath, options) => `/video?token=${encodeURIComponent(await issueMediaToken(filePath, sender, options))}`;

function request(server, url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: url, agent: false, ...options }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(2000, () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
    req.end();
  });
}

describe('video HTTP range server', () => {
  let dir;
  let filePath;
  let server;

  beforeEach(async () => {
    resetServer();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lep-video-test-'));
    filePath = path.join(dir, 'clip.mp4');
    fs.writeFileSync(filePath, Buffer.from('0123456789'));
    server = http.createServer(handleRequest);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    resetServer();
    await new Promise(resolve => setImmediate(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('serves full content and range content', async () => {
    const url = await urlFor(filePath);
    const full = await request(server, url);
    expect(full.status).toBe(200);
    expect(full.body.toString()).toBe('0123456789');

    const range = await request(server, url, { headers: { Range: 'bytes=2-5' } });
    expect(range.status).toBe(206);
    expect(range.headers['content-range']).toBe('bytes 2-5/10');
    expect(range.body.toString()).toBe('2345');
  });

  it('handles open-ended and suffix ranges', async () => {
    const url = await urlFor(filePath);
    expect((await request(server, url, { headers: { Range: 'bytes=7-' } })).body.toString()).toBe('789');
    expect((await request(server, url, { headers: { Range: 'bytes=-3' } })).body.toString()).toBe('789');
  });

  it('ignores malformed/multi ranges and rejects unsatisfiable ranges', async () => {
    const url = await urlFor(filePath);
    for (const header of ['garbage', 'bytes=abc-def', 'bytes=5-2', 'bytes=0-1, 3-4', 'items=0-1', 'bytes=-']) {
      const ignored = await request(server, url, { headers: { Range: header } });
      expect(ignored.status).toBe(200);
      expect(ignored.body.toString()).toBe('0123456789');
    }

    const invalid = await request(server, url, { headers: { Range: 'bytes=50-60' } });
    expect(invalid.status).toBe(416);
    expect(invalid.headers['content-range']).toBe('bytes */10');

    const zeroSuffix = await request(server, url, { headers: { Range: 'bytes=-0' } });
    expect(zeroSuffix.status).toBe(416);

    expect((await request(server, '/video?path=%2Fmissing.mp4')).status).toBe(403);
    expect((await request(server, '/video?token=not-a-token')).status).toBe(403);
    expect(parseRange('garbage', 10)).toBeNull();
    expect(parseRange('bytes=0-1,2-3', 10)).toBeNull();
    expect(parseRange('bytes=5-2', 10)).toBeNull();
    expect(parseRange('bytes=50-60', 10)).toEqual({ unsatisfiable: true });
  });

  it('supports HEAD without consuming the body and sets Content-Type', async () => {
    const result = await request(server, await urlFor(filePath), { method: 'HEAD' });
    expect(result.status).toBe(200);
    expect(result.headers['content-length']).toBe('10');
    expect(result.headers['content-type']).toBe('video/mp4');
    expect(result.body.length).toBe(0);
  });

  it('sets wmv MIME and Content-Type for empty files', async () => {
    const wmvPath = path.join(dir, 'clip.wmv');
    fs.writeFileSync(wmvPath, Buffer.from('wmv'));
    const wmv = await request(server, await urlFor(wmvPath));
    expect(wmv.status).toBe(200);
    expect(wmv.headers['content-type']).toBe('video/x-ms-wmv');
    expect(wmv.body.toString()).toBe('wmv');

    const emptyPath = path.join(dir, 'empty.mp4');
    fs.writeFileSync(emptyPath, Buffer.alloc(0));
    const empty = await request(server, await urlFor(emptyPath));
    expect(empty.status).toBe(200);
    expect(empty.headers['content-length']).toBe('0');
    expect(empty.headers['content-type']).toBe('video/mp4');
  });

  it('decodes the query path exactly once for % and + filenames', async () => {
    const oddPath = path.join(dir, '100% done+plus.mp4');
    fs.writeFileSync(oddPath, Buffer.from('ok'));
    const result = await request(server, await urlFor(oddPath));
    expect(result.status).toBe(200);
    expect(result.body.toString()).toBe('ok');
  });

  it('reflects file replacement and deletion without stale metadata', async () => {
    const url = await urlFor(filePath);
    fs.writeFileSync(filePath, Buffer.from('abcdefghijklmnop'));
    const grown = await request(server, url);
    expect(grown.status).toBe(200);
    expect(grown.headers['content-length']).toBe('16');
    expect(grown.body.toString()).toBe('abcdefghijklmnop');

    fs.rmSync(filePath);
    expect((await request(server, url)).status).toBe(404);
  });

  it('requires an unguessable token and never accepts a client-supplied path', async () => {
    const first = await issueMediaToken(filePath, sender);
    const second = await issueMediaToken(filePath, sender);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first).not.toContain(filePath);
    expect((await request(server, `/video?path=${encodeURIComponent(filePath)}`)).status).toBe(403);
    expect((await request(server, `/video?token=${first}&path=${encodeURIComponent(filePath)}`)).status).toBe(400);
  });

  it('restricts CORS to application origins and requires a token for preflight', async () => {
    const url = await urlFor(filePath);
    const allowed = await request(server, url, { headers: { Origin: 'http://localhost:3000' } });
    expect(allowed.status).toBe(200);
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(allowed.headers['access-control-allow-origin']).not.toBe('*');

    const fileOrigin = await request(server, url, { headers: { Origin: 'null' } });
    expect(fileOrigin.status).toBe(200);
    expect(fileOrigin.headers['access-control-allow-origin']).toBe('null');
    expect((await request(server, url, { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect((await request(server, url, { method: 'OPTIONS', headers: { Origin: 'http://localhost:3000' } })).status).toBe(204);
    expect((await request(server, '/video', { method: 'OPTIONS', headers: { Origin: 'http://localhost:3000' } })).status).toBe(403);
  });

  it('rejects expired tokens and symlink substitutions', async () => {
    const now = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now);
    const token = await issueMediaToken(filePath, sender);
    nowSpy.mockReturnValue(now + 9 * 60 * 60 * 1000);
    expect((await request(server, `/video?token=${token}`)).status).toBe(403);
    nowSpy.mockRestore();

    const valid = await issueMediaToken(filePath, sender);
    const secretPath = path.join(dir, 'secret.txt');
    fs.writeFileSync(secretPath, 'secret');
    fs.rmSync(filePath);
    fs.symlinkSync(secretPath, filePath);
    const response = await request(server, `/video?token=${valid}`);
    expect(response.status).toBe(404);
    expect(response.body.toString()).not.toContain('secret');
  });

  it('startVideoServer is idempotent while starting', async () => {
    const first = startVideoServer();
    const second = startVideoServer();
    expect(second).toBe(first);
    expect(getVideoServerPort()).toBeNull();
    expect(startVideoServer()).toBe(first);

    const port = await first;
    expect(typeof port).toBe('number');
    expect(port).toBeGreaterThan(0);
    expect(getVideoServerPort()).toBe(port);
    expect(await startVideoServer()).toBe(port);
    expect(getVideoServerError()).toBeNull();
    resetServer();
  });
});
