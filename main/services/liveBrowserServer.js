// Read-only, capability-scoped OBS browser source. Never binds to a LAN interface.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.ico': 'image/x-icon',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.eot': 'application/vnd.ms-fontobject', '.jpg': 'image/jpeg' };

function createLiveBrowserServer({ buildDir, getVideoServerPort, store, port = 8765 }) {
  let server = null;
  let starting = null;
  let base = null;
  let snapshot = null;
  let mediaUrl = null;
  let revision = null;
  const streams = new Set();
  const sockets = new Set();
  const subscribers = new Set();
  const current = () => snapshot && Date.now() - snapshot.observedAt <= 3000 ? snapshot : null;
  const push = (res, value) => {
    // A slow or suspended CEF client must not accumulate old snapshots or
    // delay a privacy transition. It reconnects and gets the latest state.
    if (res.destroyed || res.writableEnded) return;
    if (res.writableLength > 64 * 1024) { res.destroy(); return; }
    res.write('data: ' + JSON.stringify(value) + '\n\n');
  };
  const disconnectMedia = () => {
    for (const stream of streams) stream();
    streams.clear();
  };
  const update = (value) => {
    const nextUrl = value && !value.hidden && !value.settings.privacy ? value.mediaUrl : null;
    if (nextUrl !== mediaUrl) {
      disconnectMedia();
      mediaUrl = nextUrl;
      revision = nextUrl ? crypto.randomBytes(12).toString('hex') : null;
    }
    snapshot = value ? { ...value, mediaUrl: revision ? base + 'media?revision=' + revision : null } : null;
    const latest = current();
    for (const subscriber of subscribers) push(subscriber, latest);
  };
  const serve = (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; media-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const fail = code => { res.writeHead(code); res.end(); };
    if (!base || req.headers.host !== new URL(base).host || (req.headers.origin && req.headers.origin !== new URL(base).origin)
      || req.headers['sec-fetch-site'] === 'cross-site' || !['GET', 'HEAD'].includes(req.method)) return fail(403);
    const prefix = new URL(base).pathname;
    let url;
    try { url = new URL(req.url, base); } catch (_) { return fail(400); }
    if (!url.pathname.startsWith(prefix)) return fail(404);
    const relative = url.pathname.slice(prefix.length);
    if (relative === 'events') {
      if (req.method !== 'GET') return fail(405);
      if (subscribers.size >= 8) return fail(503);
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.on('close', () => subscribers.delete(res));
      res.on('error', () => { subscribers.delete(res); res.destroy(); });
      subscribers.add(res);
      res.write('retry: 500\n\n');
      push(res, current());
      return;
    }
    if (relative === 'snapshot') {
      res.setHeader('Content-Type', TYPES['.json']);
      return res.end(JSON.stringify(current()));
    }
    if (relative === 'media') {
      const active = current();
      if (!active || active.hidden || active.settings.privacy || !mediaUrl || url.searchParams.get('revision') !== revision) return fail(404);
      let source;
      try { source = new URL(mediaUrl); } catch (_) { return fail(404); }
      const videoPort = Number(getVideoServerPort());
      if (source.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(source.hostname)
        || Number(source.port) !== videoPort || source.pathname !== '/video' || source.username || source.password
        || !/^[A-Za-z0-9_-]{1,256}$/.test(source.searchParams.get('token') || '') || [...source.searchParams.keys()].join() !== 'token') return fail(404);
      let body;
      const abort = () => { body?.destroy(); upstream.destroy(); if (!res.destroyed) res.destroy(); };
      const upstream = http.request({ hostname: '127.0.0.1', port: videoPort, path: source.pathname + source.search, method: req.method,
        headers: req.headers.range ? { Range: req.headers.range } : {} }, response => {
        body = response;
        if (res.destroyed) { response.destroy(); return; }
        for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
          if (response.headers[key] !== undefined) res.setHeader(key, response.headers[key]);
        }
        res.writeHead(response.statusCode);
        response.on('error', () => res.destroy());
        response.on('aborted', () => res.destroy());
        response.pipe(res);
      });
      streams.add(abort);
      upstream.on('error', () => { if (!res.headersSent) fail(502); else res.destroy(); });
      res.on('close', () => { streams.delete(abort); body?.destroy(); upstream.destroy(); });
      upstream.end();
      return;
    }
    const file = relative || 'index.html';
    if (file !== 'index.html' && file !== 'favicon.ico' && !/^static\/(?:js|css|media)\/[A-Za-z0-9_.-]+$/.test(file)) return fail(404);
    const type = TYPES[path.extname(file)];
    if (!type) return fail(404);
    const filename = path.join(buildDir, file);
    fs.stat(filename, (err, stat) => {
      if (err || !stat.isFile()) return fail(404);
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size });
      if (req.method === 'HEAD') return res.end();
      const body = fs.createReadStream(filename);
      body.on('error', () => res.destroy());
      res.on('close', () => body.destroy());
      body.pipe(res);
    });
  };
  const start = () => {
    if (starting) return starting;
    if (base) return Promise.resolve(base);
    if (!fs.existsSync(path.join(buildDir, 'index.html'))) return Promise.reject(new Error('请先构建 LEP 网页'));
    let token = store.get('liveBrowserToken');
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
      token = crypto.randomBytes(32).toString('hex');
      store.set('liveBrowserToken', token);
    }
    const instance = http.createServer(serve);
    server = instance;
    instance.on('connection', socket => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    starting = new Promise((resolve, reject) => {
      instance.once('error', error => { if (server === instance) server = null; reject(error); });
      instance.listen(port, '127.0.0.1', () => {
        if (server !== instance) { instance.close(); reject(new Error('直播源已关闭')); return; }
        base = 'http://127.0.0.1:' + instance.address().port + '/live/' + token + '/';
        resolve(base);
      });
    }).finally(() => { starting = null; });
    return starting;
  };
  const stop = () => {
    update(null);
    for (const subscriber of subscribers) subscriber.end();
    subscribers.clear();
    base = null;
    const instance = server;
    server = null;
    if (instance) instance.close();
    for (const socket of sockets) socket.destroy();
    sockets.clear();
  };
  return { start, stop, update, getUrl: () => base };
}
module.exports = { createLiveBrowserServer };
