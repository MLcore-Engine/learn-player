/** @jest-environment node */
const fs = process.versions.electron ? require('original-fs') : require('node:fs');
const os = require('node:os');
const path = require('node:path');
const asar = require('@electron/asar');
const { clean, prepareBuild } = require('../scripts/prepare-build');
const { findAppBundle } = require('../scripts/after-pack');
const {
  normalizeAsarEntry,
  verifyAsar,
  verifyBuild,
  verifyDist,
  verifyMacAppSignatures,
  verifyRelease
} = require('../scripts/verify-release');

jest.setTimeout(30000);

const ROOT = path.resolve(__dirname, '..');
const EXPECTED_VERSION = '1.4.3';

const LIVE_FILES = [
  'main.js',
  'preload.js',
  'main/liveWindow.js',
  'main/liveOutputPreload.js',
  'main/services/liveBrowserServer.js',
  'main/dailyLearningQueries.js',
  'src/hooks/useLiveMode.ts',
  'src/hooks/useLiveShowcase.ts',
  'src/components/live/LiveOutput.tsx',
  'src/components/live/LiveStage.tsx',
  'src/components/live/LiveFeaturePanel.tsx',
  'src/components/live/ProductLiveStage.tsx',
  'src/components/live/LiveConsole.tsx',
  'src/utils/livePlayback.ts',
  'src/utils/liveSubtitles.ts',
  'src/utils/bilingualSubtitle.ts'
];

const CRITICAL_MAIN_FILES = [
  'main.js',
  'preload.js',
  'main/liveWindow.js',
  'main/liveOutputPreload.js',
  'main/services/liveBrowserServer.js'
];

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'));
}

function writeFile(root, relativePath, content) {
  const file = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function createAsarSource(root, { includeLiveServer = true } = {}) {
  writeFile(root, 'package.json', JSON.stringify({ name: 'lep', version: EXPECTED_VERSION }));
  for (const file of CRITICAL_MAIN_FILES) {
    if (!includeLiveServer && file === 'main/services/liveBrowserServer.js') continue;
    writeFile(root, file, fs.readFileSync(path.join(ROOT, file)));
  }
  writeFile(root, 'build/index.html', '<!doctype html><html><body><div id="root"></div></body></html>');
  writeFile(root, 'build/static/js/main.12345678.js', 'live-stage live-feature-panel data-live-output live-console product-stage__camera');
}

describe('LEP 1.4.3 release delivery', () => {
  test('keeps package, lockfile, mac bundle and app version aligned', () => {
    const pkg = readJson('package.json');
    const lock = readJson('package-lock.json');

    expect(pkg.version).toBe(EXPECTED_VERSION);
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages[''].version).toBe(pkg.version);
    expect(pkg.build.mac.bundleVersion).toMatch(/^1\.4\.3\.\d+$/);
    expect(Number(pkg.build.mac.bundleVersion.split('.')[3])).toBeGreaterThanOrEqual(1);
  });

  test('ships all required live service, output window and renderer files', () => {
    for (const file of LIVE_FILES) {
      const absolute = path.join(ROOT, file);
      expect(fs.existsSync(absolute)).toBe(true);
      expect(fs.statSync(absolute).size).toBeGreaterThan(0);
    }
  });

  test('never prunes production dependencies from automatic install hooks', () => {
    const scripts = readJson('package.json').scripts;
    expect(scripts.postinstall).toContain('electron-builder install-app-deps');
    for (const lifecycle of ['preinstall', 'install', 'postinstall', 'prepare', 'prepack', 'postpack']) {
      expect(scripts[lifecycle] || '').not.toMatch(/\bnpm\s+prune\b|\bprune\s+--production\b/i);
    }
    expect(scripts['prune:prod']).toBe('npm prune --production');
    expect(scripts['prune-deps']).toBeUndefined();
  });

  test('publishes 1.4.3 release notes with the macOS signing fix', () => {
    const notes = fs.readFileSync(path.join(ROOT, 'RELEASE_NOTES.md'), 'utf8');
    const versions = [...notes.matchAll(/^##\s+LEP\s+v([^\s·]+)/gm)].map(match => match[1]);
    expect(versions[0]).toBe(EXPECTED_VERSION);
    expect(new Set(versions)).toEqual(new Set([EXPECTED_VERSION]));
    expect(notes).toContain('直播');
    expect(notes).toContain('二维码');
    expect(notes).toContain('站外导流');
    expect(notes).toContain('1.4.3');
    expect(notes).toContain('签名');
  });

  test('accepts only the matching release tag in release verification', () => {
    expect(() => verifyRelease({ root: ROOT, tag: 'v1.4.3' })).not.toThrow();
    expect(() => verifyRelease({ root: ROOT, tag: 'v1.4.1' })).toThrow(/does not match package version/);
  });

  test('clean removes only generated build and dist directories', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lep-release-clean-'));
    try {
      writeFile(tempRoot, 'build/index.html', 'generated');
      writeFile(tempRoot, 'dist/artifact.txt', 'generated');
      writeFile(tempRoot, 'keep.txt', 'source');
      clean({ root: tempRoot });
      expect(fs.existsSync(path.join(tempRoot, 'build'))).toBe(false);
      expect(fs.existsSync(path.join(tempRoot, 'dist'))).toBe(false);
      expect(fs.existsSync(path.join(tempRoot, 'keep.txt'))).toBe(true);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('verifies build output and rejects missing live service files', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lep-release-build-'));
    const buildDir = path.join(tempRoot, 'build');
    try {
      fs.mkdirSync(path.join(buildDir, 'static', 'js'), { recursive: true });
      fs.writeFileSync(path.join(buildDir, 'index.html'), '<!doctype html><html></html>');
      fs.writeFileSync(
        path.join(buildDir, 'static', 'js', 'main.12345678.js'),
        'live-stage live-feature-panel data-live-output live-console product-stage__camera'
      );
      prepareBuild({ root: ROOT, buildDir });

      expect(verifyBuild({ root: ROOT, buildDir })).toMatchObject({
        mainFiles: CRITICAL_MAIN_FILES.length,
        rendererBundles: 1
      });

      fs.rmSync(path.join(buildDir, 'main', 'services', 'liveBrowserServer.js'));
      expect(() => verifyBuild({ root: ROOT, buildDir })).toThrow(/Missing required file/);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('verifies app.asar contents, packaged version and update manifests', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lep-release-asar-'));
    try {
      const sourceRoot = path.join(tempRoot, 'source');
      const distDir = path.join(tempRoot, 'dist');
      createAsarSource(sourceRoot);
      const asarFile = path.join(distDir, 'mac-arm64', 'LEP.app', 'Contents', 'Resources', 'app.asar');
      fs.mkdirSync(path.dirname(asarFile), { recursive: true });
      await asar.createPackage(sourceRoot, asarFile);
      writeFile(distDir, 'latest-mac.yml', `version: ${EXPECTED_VERSION}\nfiles: []\n`);
      writeFile(distDir, 'local-backups/LEP-1.3.3/LEP.app/Contents/Resources/app.asar', 'historical');
      writeFile(distDir, 'live-preview/mac-arm64/LEP.app/Contents/Resources/app.asar', 'preview');

      expect(verifyDist({ root: sourceRoot, distDir, version: EXPECTED_VERSION })).toMatchObject({
        version: EXPECTED_VERSION,
        asarFiles: 1,
        manifests: ['latest-mac.yml']
      });

      writeFile(distDir, 'latest-mac.yml', 'version: 1.4.0\nfiles: []\n');
      expect(() => verifyDist({ root: sourceRoot, distDir, version: EXPECTED_VERSION }))
        .toThrow(/does not declare version 1\.4\.3/);

      const incompleteRoot = path.join(tempRoot, 'incomplete');
      const incompleteAsar = path.join(tempRoot, 'incomplete.asar');
      createAsarSource(incompleteRoot, { includeLiveServer: false });
      await asar.createPackage(incompleteRoot, incompleteAsar);
      expect(() => verifyAsar(incompleteAsar, { root: null, version: EXPECTED_VERSION }))
        .toThrow(/missing required entry: \/main\/services\/liveBrowserServer\.js/);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('limits official releases to macOS arm64 and Windows x64', () => {
    const pkg = readJson('package.json');
    const release = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');

    expect(pkg.scripts['build:linux']).toBeUndefined();
    expect(pkg.scripts['build:all']).not.toContain('--linux');
    expect(pkg.build.linux).toBeUndefined();
    expect(pkg.scripts['build:mac']).toContain('--arm64');
    expect(pkg.scripts['build:win']).toContain('--x64');

    expect(release).toContain('macos-latest');
    expect(release).toContain('windows-latest');
    expect(release).not.toContain('macos-15-intel');
    expect(release).not.toContain('macos-x64');
    expect(release).not.toMatch(/\blinux\b/i);
    expect(release).not.toContain('merge-mac-update-metadata.js');
    expect(release).toContain('artifacts/macos-arm64/latest-mac.yml');
  });

  test('gates release packaging on reusable CI tests and artifact verification', () => {
    const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const release = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');

    expect(ci).toMatch(/workflow_call:/);
    expect(ci).toMatch(/npm run typecheck/);
    expect(ci).toMatch(/npm run test:renderer/);
    expect(ci).toMatch(/npm run test:main/);
    expect(ci).toMatch(/npm run build:electron/);
    expect(ci).toMatch(/verify:release -- --build/);

    expect(release).toMatch(/uses: \.\/\.github\/workflows\/ci\.yml/);
    expect(release).toMatch(/needs:\s*quality/);
    expect(release).toMatch(/verify:release -- --dist dist/);
  });

  test('includes a macOS fallback signing hook and signature gate', () => {
    const pkg = readJson('package.json');
    expect(pkg.build.afterPack).toBe('scripts/after-pack.js');
    expect(typeof verifyMacAppSignatures).toBe('function');

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lep-mac-sign-'));
    try {
      const appPath = path.join(tempRoot, 'mac-arm64', 'LEP.app');
      fs.mkdirSync(appPath, { recursive: true });
      expect(findAppBundle(path.dirname(appPath), 'LEP')).toBe(appPath);
      if (process.platform === 'darwin') {
        expect(() => verifyMacAppSignatures(tempRoot)).toThrow(/missing code signature resources/);
      } else {
        expect(verifyMacAppSignatures(tempRoot)).toMatchObject({ skipped: true, verified: 0 });
      }
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });


test('normalizes asar entry paths for native extraction APIs', () => {
  expect(normalizeAsarEntry('/main/services/liveBrowserServer.js')).toBe(
    path.join('main', 'services', 'liveBrowserServer.js')
  );
  expect(normalizeAsarEntry('\\main\\services\\liveBrowserServer.js', '\\')).toBe(
    'main\\services\\liveBrowserServer.js'
  );
});
});
