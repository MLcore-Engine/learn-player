const path = require('path');
const { fileURLToPath } = require('url');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const APP_INDEX_PATH = path.resolve(__dirname, '..', '..', 'build', 'index.html');

function isPackagedApp() {
  try {
    const { app } = require('electron');
    if (typeof app?.isPackaged === 'boolean') return app.isPackaged;
  } catch (_) {}
  return process.defaultApp === false;
}

function getDevServerOrigin() {
  // A packaged install must never grant IPC privileges to a command-line dev
  // server URL. process.defaultApp is false in packaged Electron apps.
  if (isPackagedApp()) return null;
  const argument = process.argv.find(arg => arg.startsWith('--devServerUrl='));
  if (!argument) return null;
  try {
    const url = new URL(argument.slice('--devServerUrl='.length));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return LOOPBACK_HOSTS.has(url.hostname) ? url.origin : null;
  } catch (_) {
    return null;
  }
}

function isTrustedAppUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  try {
    const url = new URL(rawUrl);
    if (url.protocol === 'file:') {
      try { return path.resolve(fileURLToPath(url)) === APP_INDEX_PATH; } catch (_) { return false; }
    }
    if (url.protocol === 'lep:') return url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.origin === getDevServerOrigin()) return true;
    return !isPackagedApp() && LOOPBACK_HOSTS.has(url.hostname)
      && (url.port === '3000' || url.port === '');
  } catch (_) {
    return false;
  }
}

/** Only the application's top frame may use privileged IPC handlers. */
function isTrustedIpc(event, mainWindow) {
  const sender = event?.sender;
  const appContents = mainWindow?.webContents;
  if (!sender || !appContents || sender !== appContents || sender.isDestroyed?.()) return false;
  const frame = event.senderFrame;
  if (frame) {
    if (sender.mainFrame && frame !== sender.mainFrame
      && (!frame.routingId || frame.routingId !== sender.mainFrame.routingId)) return false;
    if (frame.url && !isTrustedAppUrl(frame.url)) return false;
  }
  return true;
}

function getAllowedAppOrigins() {
  const origins = new Set([
    'null', // Electron's file:// app origin
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'https://localhost:3000',
    'https://127.0.0.1:3000',
    'lep://localhost'
  ]);
  const devOrigin = getDevServerOrigin();
  if (devOrigin) origins.add(devOrigin);
  return origins;
}

module.exports = { isTrustedAppUrl, isTrustedIpc, getAllowedAppOrigins };
