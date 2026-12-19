/** @jest-environment node */
const path = require('path');
const { pathToFileURL } = require('url');
const { isTrustedAppUrl, isTrustedIpc } = require('./ipcSecurity');

it('trusts only the packaged app document, loopback dev server, and explicit dev origin', () => {
  const appUrl = pathToFileURL(path.resolve(__dirname, '..', '..', 'build', 'index.html')).toString();
  expect(isTrustedAppUrl(appUrl)).toBe(true);
  expect(isTrustedAppUrl(pathToFileURL(path.resolve(__dirname, '..', '..', 'build', 'evil.html')).toString())).toBe(false);
  expect(isTrustedAppUrl('http://localhost:3000/')).toBe(true);
  expect(isTrustedAppUrl('https://evil.example/')).toBe(false);
});

it('trusts an explicit loopback dev origin but never a remote command-line origin', () => {
  const originalArgv = process.argv;
  try {
    process.argv = [...originalArgv, '--devServerUrl=http://127.0.0.1:4312'];
    expect(isTrustedAppUrl('http://127.0.0.1:4312/')).toBe(true);
    process.argv = [...originalArgv, '--devServerUrl=https://evil.example'];
    expect(isTrustedAppUrl('https://evil.example/')).toBe(false);
  } finally {
    process.argv = originalArgv;
  }
});

it('does not trust dev server pages from a packaged install', () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'defaultApp');
  try {
    Object.defineProperty(process, 'defaultApp', { value: false, configurable: true });
    expect(isTrustedAppUrl('http://localhost:3000/')).toBe(false);
    expect(isTrustedAppUrl(pathToFileURL(path.resolve(__dirname, '..', '..', 'build', 'index.html')).toString())).toBe(true);
  } finally {
    if (descriptor) Object.defineProperty(process, 'defaultApp', descriptor);
    else delete process.defaultApp;
  }
});

it('accepts only the application webContents top frame', () => {
  const mainFrame = { routingId: 1, url: 'http://localhost:3000/' };
  const sender = { isDestroyed: () => false, mainFrame };
  const mainWindow = { webContents: sender };
  expect(isTrustedIpc({ sender, senderFrame: mainFrame }, mainWindow)).toBe(true);
  expect(isTrustedIpc({ sender, senderFrame: { routingId: 2, url: 'http://localhost:3000/' } }, mainWindow)).toBe(false);
  expect(isTrustedIpc({ sender, senderFrame: { routingId: 1, url: 'https://evil.example/' } }, mainWindow)).toBe(false);
  expect(isTrustedIpc({ sender: {} }, mainWindow)).toBe(false);
});
