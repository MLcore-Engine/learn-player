const fs = require('fs');
const http = require('http');
const path = require('path');
const { resolveMediaToken, openMediaFile, resetMediaAccess } = require('./mediaAccess');
const { getAllowedAppOrigins } = require('./ipcSecurity');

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

function pipeFile(res, filePath, handle, start, end) {
  if (isResponseClosed(res)) {
    void handle.close().catch(() => {});
    return;
  }
  // Keep the FileHandle alive until the stream closes. Passing its raw fd to
  // an auto-closing stream while dropping the handle causes a later GC double
  // close (EBADF).
  const stream = fs.createReadStream(filePath, { fd: handle.fd, start, end, autoClose: false });
  let closed = false;
  const closeHandle = () => {
    if (closed) return;
    closed = true;
    void handle.close().catch(() => {});
  };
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
    closeHandle();
    if (!res.destroyed) res.destroy();
  });
  stream.on('close', () => {
    cleanup();
    closeHandle();
  });
  res.on('close', onClose);
  res.on('error', onError);
  stream.pipe(res);
}

const ALLOWED_ORIGINS = getAllowedAppOrigins();

function applyRequestSecurityHeaders(req, res) {
  res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
  res.setHeader('Vary', 'Origin');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const origin = req.headers.origin;
  if (origin) {
    if (!ALLOWED_ORIGINS.has(origin)) return false;
    // A random token remains required even for the opaque file:// origin.
    if (req.headers['sec-fetch-site'] === 'cross-site' && origin !== 'null') return false;
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  return true;
}

/** Async request handler: no filesystem calls block Electron's main thread. */
async function handleRequest(req, res) {
  if (!applyRequestSecurityHeaders(req, res)) {
    res.writeHead(403);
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

  const tokens = requestUrl.searchParams.getAll('token');
  const grant = tokens.length === 1 ? resolveMediaToken(tokens[0]) : null;
  if (!grant) {
    res.writeHead(403);
    return res.end();
  }
  // Paths are deliberately not accepted from HTTP clients. The token is the
  // only binding between a request and a main-process-authorized file.
  if (requestUrl.searchParams.has('path')) {
    res.writeHead(400);
    return res.end();
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET,HEAD,OPTIONS' });
    return res.end();
  }

  let opened = null;
  try {
    opened = await openMediaFile(grant.path);
    if (isResponseClosed(res)) return;
    const size = opened.size;
    const contentType = mimeFor(opened.path);
    const range = req.method === 'GET' ? parseRange(req.headers.range, size) : null;
    if (range?.unsatisfiable) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }

    if (req.method === 'HEAD') {
      res.writeHead(200, {
        'Accept-Ranges': 'bytes',
        'Content-Length': size,
        'Content-Type': contentType
      });
      return res.end();
    }

    if (size === 0) {
      res.writeHead(200, {
        'Content-Length': 0,
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes'
      });
      return res.end();
    }

    if (!range) {
      res.writeHead(200, {
        'Content-Length': size,
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes'
      });
      const handle = opened.handle;
      opened = null;
      return pipeFile(res, grant.path, handle, 0, size - 1);
    }

    const length = range.end - range.start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': length,
      'Content-Type': contentType
    });
    const handle = opened.handle;
    opened = null;
    return pipeFile(res, grant.path, handle, range.start, range.end);
  } catch (_) {
    if (res.headersSent) {
      if (!res.destroyed) res.destroy();
      return;
    }
    if (!isResponseClosed(res)) {
      res.writeHead(404);
      res.end();
    }
  } finally {
    if (opened) await opened.handle.close().catch(() => {});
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
  resetMediaAccess();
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
