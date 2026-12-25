/** @jest-environment node */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { Writable, Readable } = require('stream');
const { createLiveBrowserServer } = require('./liveBrowserServer');

// Mock sockets, not route logic, so policy can be verified in CI sandboxes
// without permission to bind TCP ports. smoke-live.js exercises actual sockets.
test('scoped browser source is read-only, proxies media, fails closed on privacy and stop', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lep-browser-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<html>LEP</html>');
  let handler;
  const instance = new EventEmitter();
  instance.listen = jest.fn((_port, _host, callback) => callback());
  instance.address = () => ({ port: 8765 });
  instance.close = jest.fn();
  const createServer = jest.spyOn(http, 'createServer').mockImplementation(callback => {
    handler = callback;
    return instance;
  });
  const upstream = new EventEmitter();
  upstream.destroy = jest.fn();
  let onUpstream;
  upstream.end = () => {
    const response = Readable.from(['data']);
    response.headers = { 'content-type': 'video/mp4', 'content-range': 'bytes 0-3/4' };
    response.statusCode = 206;
    onUpstream(response);
  };
  const requestMedia = jest.spyOn(http, 'request').mockImplementation((_options, callback) => {
    onUpstream = callback;
    return upstream;
  });
  const request = (url, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const parsed = new URL(url);
    let body = '';
    const res = new Writable({ write(chunk, _encoding, cb) { body += chunk.toString(); cb(); } });
    res.headers = {};
    res.setHeader = (key, value) => { res.headers[key] = value; };
    res.writeHead = (status, values = {}) => { res.statusCode = status; Object.assign(res.headers, values); };
    res.on('finish', () => resolve({ status: res.statusCode || 200, body, headers: res.headers }));
    res.on('error', reject);
    handler({ url: parsed.pathname + parsed.search, method, headers: { host: parsed.host, ...headers } }, res);
  });
  const store = new Map();
  const browser = createLiveBrowserServer({ buildDir: dir, getVideoServerPort: () => 6459, store, port: 8765 });
  try {
    const base = await browser.start();
    expect(instance.listen).toHaveBeenCalledWith(8765, '127.0.0.1', expect.any(Function));
    expect((await request(base)).status).toBe(200);
    expect((await request(base + 'snapshot')).body).toBe('null');
    expect((await request(new URL('/snapshot', base))).status).toBe(404);
    expect((await request(base + 'snapshot', { origin: 'https://example.com' })).status).toBe(403);
    expect((await request(base + 'snapshot', { host: 'example.com' })).status).toBe(403);
    expect((await request(base + 'snapshot', {}, 'POST')).status).toBe(403);
    const value = { mediaUrl: 'http://127.0.0.1:6459/video?token=private-video-token', observedAt: Date.now(), hidden: false, settings: { privacy: false }, english: 'Keep learning.' };
    // Event stream remains open across updates instead of polling. Check
    // initial null, fresh data and immediate privacy notification.
    let events = '';
    const parsed = new URL(base + 'events');
    const subscription = new Writable({ write(chunk, _encoding, cb) { events += chunk.toString(); cb(); } });
    subscription.setHeader = jest.fn();
    subscription.writeHead = jest.fn();
    handler({ url: parsed.pathname, method: 'GET', headers: { host: parsed.host } }, subscription);
    expect(subscription.writeHead).toHaveBeenCalledWith(200, expect.objectContaining({ 'Content-Type': expect.stringContaining('text/event-stream') }));
    expect(events).toContain('data: null');
    browser.update(value);
    expect(events).toContain('Keep learning.');
    expect(events).not.toContain('private-video-token');
    const snapshot = await request(base + 'snapshot');
    expect(snapshot.body).not.toContain('private-video-token');
    const media = JSON.parse(snapshot.body).mediaUrl;
    expect((await request(media, { range: 'bytes=0-3' })).status).toBe(206);
    expect(requestMedia).toHaveBeenCalledWith(expect.objectContaining({
      hostname: '127.0.0.1', port: 6459, path: '/video?token=private-video-token', headers: { Range: 'bytes=0-3' }
    }), expect.any(Function));
    browser.update({ ...value, observedAt: Date.now() - 4000 });
    expect((await request(base + 'snapshot')).body).toBe('null');
    expect((await request(media)).status).toBe(404);
    browser.update({ ...value, hidden: true, settings: { privacy: true }, english: '' });
    expect(JSON.parse((await request(base + 'snapshot')).body).mediaUrl).toBeNull();
    const lastEvent = events.trim().split('data: ').pop();
    expect(JSON.parse(lastEvent)).toMatchObject({ hidden: true, mediaUrl: null });
    expect((await request(media)).status).toBe(404);
    browser.stop();
    expect(browser.getUrl()).toBeNull();
    expect(instance.close).toHaveBeenCalled();
    await browser.start();
    expect(store.get('liveBrowserToken')).toBe(new URL(base).pathname.split('/')[2]);
  } finally {
    browser.stop();
    createServer.mockRestore();
    requestMedia.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
