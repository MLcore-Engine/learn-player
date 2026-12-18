const fs = require('fs');
const http = require('http');
const path = require('path');

const VIDEO_SERVER_PORT = 6459;
let videoServer = null;
let videoServerPort = null;
let videoServerError = null;
let isListening = false;
let startingPromise = null;
let pendingStartupResolve = null;
let lifecycleId = 0;

const MIME_BY_EXT = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.ts': 'video/mp2t',
  '.avi': 'video/x-msvideo', '.flv': 'video/x-flv', '.wmv': 'video/x-ms-wmv'
};

function mimeFor(filePath) {
  return MIME_BY_EXT[path.extname(filePath).toLowerCase()] || 'video/mp4';
}

/**
 * Always stat the file on demand. A previous 1s metadata cache could return a
 * stale size after the file was replaced or deleted (wrong Content-Length / 200
 * instead of 404). One async stat per request is cheap compared to streaming
 * and benefits from the OS page cache.
 */
async function statVideo(filePath) {
  const stat = await fs.promises.stat(filePath);
  if (!stat.isFile()) return null;
  return { size: stat.size, mtimeMs: stat.mtimeMs };
}

/**
 * Parse a single byte range.
 * - null: header absent, malformed, non-bytes unit, or multi-range -> ignore (200 full)
 * - { unsatisfiable: true }: syntactically valid but outside the current file -> 416
 * - { start, end }: satisfiable range -> 206
 */
function parseRange(rangeHeader, fileSize) {
  if (typeof rangeHeader !== 'string') return null;
  const trimmed = rangeHeader.trim();
  if (!trimmed) return null;

  const unitMatch = /^bytes=(.*)$/i.exec(trimmed);
  if (!unitMatch) return null;
  const spec = unitMatch[1].trim();
  if (!spec || spec.includes(',')) return null;

  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return null;
  const [, startText, endText] = match;
  if (!startText && !endText) return null;

  if (!startText) {
    const suffixLength = Number(endText);
    if (!Number.isFinite(suffixLength) || !Number.isSafeInteger(suffixLength)) {
      if (fileSize <= 0) return { unsatisfiable: true };
      return { start: 0, end: fileSize - 1 };
    }
    if (suffixLength <= 0 || fileSize <= 0) return { unsatisfiable: true };
    return { start: Math.max(0, fileSize - suffixLength), end: fileSize - 1 };
  }

  const start = Number(startText);
  if (!Number.isSafeInteger(start)) return { unsatisfiable: true };
  if (start >= fileSize) return { unsatisfiable: true };

  let end = fileSize - 1;
  if (endText) {
    const rawEnd = Number(endText);
    if (Number.isSafeInteger(rawEnd)) {
      if (rawEnd < start) return null;
      end = Math.min(rawEnd, fileSize - 1);
    }
  }
  return { start, end };
}

function isResponseClosed(res) {
  return res.destroyed || res.writableEnded;
}

function pipeFile(res, filePath, start, end) {
  if (isResponseClosed(res)) return;
  const stream = fs.createReadStream(filePath, { start, end });
  const cleanup = () => {
    res.removeListener('close', onClose);
    res.removeListener('error', onError);
  };
  const onClose = () => {
    stream.destroy();
  };
  const onError = () => {
    stream.destroy();
  };
  stream.on('error', () => {
    cleanup();
    if (!res.destroyed) res.destroy();
  });
  stream.on('close', cleanup);
  res.on('close', onClose);
  res.on('error', onError);
  stream.pipe(res);
}

/** Async request handler: no filesystem calls block Electron's main thread. */
async function handleRequest(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range');
  res.setHeader('Cache-Control', 'private, max-age=0');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET,HEAD,OPTIONS' });
    return res.end();
  }

  let requestUrl;
  try {
    requestUrl = new URL(req.url || '/', 'http://localhost');
  } catch (_) {
    res.writeHead(400);
    return res.end();
  }
  if (requestUrl.pathname !== '/video') {
    res.writeHead(404);
    return res.end();
  }

  // URLSearchParams decodes the query exactly once. Do not decodeURIComponent
  // again, otherwise a path containing '%' becomes a 400.
  const requestedPath = requestUrl.searchParams.get('path');
  if (!requestedPath) {
    res.writeHead(400);
    return res.end();
  }
  const filePath = path.isAbsolute(requestedPath) ? requestedPath : path.resolve(requestedPath);

  try {
    const stat = await statVideo(filePath);
    if (isResponseClosed(res)) return;
    if (!stat) {
      res.writeHead(404);
      return res.end();
    }

    const contentType = mimeFor(filePath);
    const range = req.method === 'GET' ? parseRange(req.headers.range, stat.size) : null;
    if (range?.unsatisfiable) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }

    if (req.method === 'HEAD') {
      res.writeHead(200, {
        'Accept-Ranges': 'bytes',
        'Content-Length': stat.size,
        'Content-Type': contentType
      });
      return res.end();
    }

    if (stat.size === 0) {
      res.writeHead(200, {
        'Content-Length': 0,
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes'
      });
      return res.end();
    }

    if (!range) {
      res.writeHead(200, {
        'Content-Length': stat.size,
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes'
      });
      return pipeFile(res, filePath, 0, stat.size - 1);
    }

    const length = range.end - range.start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${range.start}-${range.end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': length,
      'Content-Type': contentType
    });
    return pipeFile(res, filePath, range.start, range.end);
  } catch (_) {
    if (res.headersSent) {
      if (!res.destroyed) res.destroy();
      return;
    }
    if (!isResponseClosed(res)) {
      res.writeHead(404);
      res.end();
    }
  }
}

function startVideoServer() {
  if (videoServer && isListening) return Promise.resolve(videoServerPort);
  if (startingPromise) return startingPromise;

  const attemptId = ++lifecycleId;
  let resolveStartup;
  const startup = new Promise((resolve) => {
    resolveStartup = resolve;
  });
  startingPromise = startup;
  pendingStartupResolve = resolveStartup;

  const isStale = () => lifecycleId !== attemptId;
  const finish = (port) => {
    if (lifecycleId === attemptId && startingPromise === startup) {
      startingPromise = null;
      pendingStartupResolve = null;
    }
    resolveStartup(port);
  };

  const listen = (server, port) => {
    const onError = (error) => {
      if (isStale()) {
        try { server.close(); } catch (_) {}
        finish(null);
        return;
      }
      videoServerError = error;
      isListening = false;
      if (error.code === 'EADDRINUSE' && port === VIDEO_SERVER_PORT) {
        console.warn(`【主进程】视频端口 ${VIDEO_SERVER_PORT} 被占用，切换到随机端口`);
        try { server.close(); } catch (_) {}
        listen(http.createServer(handleRequest), 0);
        return;
      }
      console.error('【主进程】视频服务启动失败:', error.message);
      if (videoServer === server) videoServer = null;
      finish(null);
    };

    server.on('error', onError);
    videoServer = server;
    try {
      server.listen(port, '127.0.0.1', () => {
        if (isStale()) {
          try { server.close(); } catch (_) {}
          finish(null);
          return;
        }
        videoServer = server;
        videoServerPort = server.address()?.port ?? port;
        isListening = true;
        videoServerError = null;
        finish(videoServerPort);
      });
    } catch (error) {
      onError(error);
    }
  };

  listen(http.createServer(handleRequest), VIDEO_SERVER_PORT);
  return startup;
}

function resetServer() {
  lifecycleId += 1;
  const resolvePending = pendingStartupResolve;
  startingPromise = null;
  pendingStartupResolve = null;
  if (resolvePending) resolvePending(null);
  const server = videoServer;
  videoServer = null;
  videoServerPort = null;
  videoServerError = null;
  isListening = false;
  if (server) {
    try {
      if (server.listening) {
        server.removeAllListeners();
        server.close();
      } else {
        // Cancels a pending listen; stale callbacks guard any late events.
        server.close(() => {});
      }
    } catch (error) {
      console.warn('【主进程】重置视频服务失败:', error.message);
    }
  }
}

function getVideoServerPort() {
  if (videoServer && isListening) return videoServer.address()?.port || videoServerPort;
  startVideoServer();
  return null;
}

function getVideoServerError() {
  return videoServerError;
}

module.exports = {
  startVideoServer, getVideoServerPort, getVideoServerError,
  resetServer, handleRequest, parseRange, VIDEO_SERVER_PORT
};
