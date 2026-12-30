#!/usr/bin/env node
'use strict';

// Use Electron's unpatched fs when this verifier runs under ELECTRON_RUN_AS_NODE.
// The asar-aware fs reports app.asar as a virtual directory and cannot stat it as a file.
const fs = process.versions.electron ? require('original-fs') : require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

const REQUIRED_SOURCE_FILES = [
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

const BUILD_REQUIRED_FILES = [
  'index.html',
  'main.js',
  'preload.js',
  'main/liveWindow.js',
  'main/liveOutputPreload.js',
  'main/services/liveBrowserServer.js'
];

const ASAR_REQUIRED_FILES = [
  '/build/index.html',
  '/main.js',
  '/main/liveWindow.js',
  '/main/liveOutputPreload.js',
  '/main/services/liveBrowserServer.js',
  '/preload.js'
];

const LIVE_MAIN_MARKERS = {
  'main/liveWindow.js': ['liveOutputPreload', 'SNAPSHOT_INTERVAL_MS'],
  'main/liveOutputPreload.js': ['contextBridge', 'liveOutput'],
  'main/services/liveBrowserServer.js': ['text/event-stream', 'liveBrowserToken']
};

const RENDERER_MARKERS = ['live-stage', 'live-feature-panel', 'data-live-output', 'live-console', 'product-stage__camera'];
const AUTO_INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepare', 'prepack', 'postpack'];
const SKIPPED_DIRECTORIES = new Set([
  '.git',
  'node_modules',
  'app.asar.unpacked',
  'local-backups',
  'live-preview'
]);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeAsarEntry(entry, separator = path.sep) {
  return entry.replace(/\\/g, '/').replace(/^\/+/, '').split('/').join(separator);
}


function readJson(file) {
  let source;
  try {
    source = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`Cannot read ${file}: ${error.message}`);
  }
  try {
    return JSON.parse(source);
  } catch (error) {
    throw new Error(`Invalid JSON in ${file}: ${error.message}`);
  }
}

function readText(file, label = file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`Cannot read ${label}: ${error.message}`);
  }
}

function requireFile(file, label) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (_) {
    throw new Error(`Missing required file: ${label}`);
  }
  assert(stat.isFile() && stat.size > 0, `Required file is empty or not a file: ${label}`);
  return file;
}

function assertMarkers(content, markers, label) {
  const missing = markers.filter(marker => !content.includes(marker));
  assert(missing.length === 0, `${label} is missing expected markers: ${missing.join(', ')}`);
}

function resolveWithinRoot(root, candidate) {
  return path.isAbsolute(candidate) ? candidate : path.join(root, candidate);
}

function walkFiles(directory, predicate = () => true) {
  const result = [];
  const visit = dir => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) visit(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        const file = path.join(dir, entry.name);
        if (predicate(file)) result.push(file);
      }
    }
  };
  visit(directory);
  return result.sort();
}

function findMacAppBundles(directory) {
  const apps = [];
  const visit = dir => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIPPED_DIRECTORIES.has(entry.name)) continue;
      const candidate = path.join(dir, entry.name);
      if (entry.name.endsWith('.app')) {
        apps.push(candidate);
      } else {
        visit(candidate);
      }
    }
  };
  visit(directory);
  return apps.sort();
}

function verifyMacAppSignatures(distDir) {
  const resolvedDist = path.resolve(distDir);
  const apps = findMacAppBundles(resolvedDist);
  if (process.platform !== 'darwin') {
    return { verified: 0, apps: [], skipped: true };
  }

  for (const appPath of apps) {
    const relative = path.relative(ROOT, appPath) || appPath;
    const codeResources = path.join(appPath, 'Contents', '_CodeSignature', 'CodeResources');
    assert(fs.existsSync(codeResources), `macOS app is missing code signature resources: ${relative}`);
    const result = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], {
      encoding: 'utf8'
    });
    if (result.error) {
      throw new Error(`Cannot verify macOS app signature for ${relative}: ${result.error.message}`);
    }
    assert(result.status === 0,
      `macOS app signature verification failed for ${relative}: ${(result.stderr || result.stdout || '').trim()}`);
  }

  return { verified: apps.length, apps: apps.map(appPath => path.relative(ROOT, appPath)), skipped: false };
}

function assertLiveMainFiles(readFile, label) {
  for (const [file, markers] of Object.entries(LIVE_MAIN_MARKERS)) {
    const content = readFile(file);
    assertMarkers(content, markers, `${label}/${file}`);
  }
}

function readRendererBundlesFromDirectory(buildDirectory) {
  const bundleDirectory = path.join(buildDirectory, 'static', 'js');
  assert(fs.existsSync(bundleDirectory), `Missing renderer bundle directory: ${bundleDirectory}`);
  const bundles = fs.readdirSync(bundleDirectory)
    .filter(name => name.endsWith('.js'))
    .sort();
  assert(bundles.length > 0, `No renderer JavaScript bundles found in ${bundleDirectory}`);
  return bundles.map(name => ({
    name,
    content: fs.readFileSync(path.join(bundleDirectory, name), 'utf8')
  }));
}

function assertRendererMarkers(bundles, label) {
  const content = bundles.map(bundle => bundle.content).join('\n');
  assertMarkers(content, RENDERER_MARKERS, label);
}

function verifyRelease({ root = ROOT, tag = process.env.RELEASE_TAG || null } = {}) {
  const packageFile = path.join(root, 'package.json');
  const lockFile = path.join(root, 'package-lock.json');
  const notesFile = path.join(root, 'RELEASE_NOTES.md');
  const pkg = readJson(packageFile);
  const lock = readJson(lockFile);
  const version = pkg.version;

  assert(typeof version === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version),
    `package.json version is not a valid semantic version: ${String(version)}`);
  assert(lock.version === version, `package-lock.json version ${lock.version} does not match package.json ${version}`);
  assert(lock.packages && lock.packages[''] && lock.packages[''].version === version,
    `package-lock.json packages[""].version ${lock.packages?.['']?.version} does not match package.json ${version}`);

  const bundleVersion = pkg.build?.mac?.bundleVersion;
  const bundleMatch = typeof bundleVersion === 'string'
    ? bundleVersion.match(new RegExp(`^${escapeRegExp(version)}\\.(\\d+)$`))
    : null;
  assert(bundleMatch && Number(bundleMatch[1]) >= 1,
    `mac bundleVersion must be ${version}.<build> with a positive build number; got ${String(bundleVersion)}`);

  const notes = readText(notesFile, 'RELEASE_NOTES.md');
  const noteVersions = [...notes.matchAll(/^##\s+LEP\s+v([^\s·]+)/gm)].map(match => match[1]);
  assert(noteVersions.length > 0, 'RELEASE_NOTES.md must contain a "## LEP v<version>" heading');
  assert(noteVersions[0] === version, `RELEASE_NOTES.md starts at ${noteVersions[0]}, expected ${version}`);
  const staleNotes = noteVersions.filter(noteVersion => noteVersion !== version);
  assert(staleNotes.length === 0, `RELEASE_NOTES.md still contains other release versions: ${staleNotes.join(', ')}`);

  for (const file of REQUIRED_SOURCE_FILES) {
    requireFile(path.join(root, file), file);
  }
  assertLiveMainFiles(file => readText(path.join(root, file), file), 'source');

  const scripts = pkg.scripts || {};
  assert(typeof scripts.postinstall === 'string' &&
    scripts.postinstall.includes('electron-builder install-app-deps'),
    'package.json postinstall must keep rebuilding Electron native dependencies');
  for (const name of AUTO_INSTALL_SCRIPTS) {
    const command = scripts[name];
    if (typeof command === 'string') {
      assert(!/\bnpm\s+prune\b|\bprune\s+--production\b/i.test(command),
        `Automatic lifecycle script "${name}" must not prune production dependencies: ${command}`);
    }
  }
  assert(scripts['prune:prod'] === 'npm prune --production',
    'package.json should expose production pruning only through the explicit prune:prod script');

  if (tag) {
    assert(tag === version || tag === `v${version}`,
      `Release tag ${tag} does not match package version ${version}`);
  }

  return {
    version,
    bundleVersion,
    sourceFiles: REQUIRED_SOURCE_FILES.length,
    releaseNotesVersion: noteVersions[0]
  };
}

function verifyBuild({ root = ROOT, buildDir = path.join(root, 'build') } = {}) {
  const resolvedBuildDir = resolveWithinRoot(root, buildDir);
  assert(fs.existsSync(resolvedBuildDir) && fs.statSync(resolvedBuildDir).isDirectory(),
    `Build directory does not exist: ${resolvedBuildDir}`);

  for (const file of BUILD_REQUIRED_FILES) {
    requireFile(path.join(resolvedBuildDir, file), `build/${file}`);
  }

  for (const file of CRITICAL_MAIN_FILES) {
    const source = path.join(root, file);
    const built = path.join(resolvedBuildDir, file);
    requireFile(source, file);
    requireFile(built, `build/${file}`);
    assert(fs.readFileSync(source).equals(fs.readFileSync(built)),
      `Stale build output: build/${file} does not match ${file}`);
  }

  assertLiveMainFiles(file => readText(path.join(resolvedBuildDir, file), `build/${file}`), 'build');
  const bundles = readRendererBundlesFromDirectory(resolvedBuildDir);
  assertRendererMarkers(bundles, 'Renderer build');

  return {
    buildDir: resolvedBuildDir,
    mainFiles: CRITICAL_MAIN_FILES.length,
    rendererBundles: bundles.length
  };
}

function loadAsar() {
  try {
    return require('@electron/asar');
  } catch (error) {
    throw new Error(`@electron/asar is required to inspect packaged builds: ${error.message}`);
  }
}

function verifyAsar(asarFile, { root = ROOT, version, buildDir = null } = {}) {
  const resolvedAsar = path.resolve(asarFile);
  requireFile(resolvedAsar, resolvedAsar);
  const asar = loadAsar();
  const entries = new Set(asar.listPackage(resolvedAsar).map(entry => {
    const normalized = entry.replace(/\\/g, '/').replace(/^\/+/, '');
    return `/${normalized}`;
  }));

  for (const file of ASAR_REQUIRED_FILES) {
    assert(entries.has(file), `app.asar is missing required entry: ${file}`);
  }

  const extract = entry => asar.extractFile(resolvedAsar, normalizeAsarEntry(entry));
  const packagedPackage = JSON.parse(extract('/package.json').toString('utf8'));
  const expectedVersion = version || packagedPackage.version;
  assert(packagedPackage.version === expectedVersion,
    `app.asar package version ${packagedPackage.version} does not match expected ${expectedVersion}`);

  assertLiveMainFiles(file => extract(`/${file}`).toString('utf8'), 'app.asar');

  if (root) {
    for (const file of CRITICAL_MAIN_FILES) {
      const source = path.join(root, file);
      requireFile(source, file);
      assert(extract(`/${file}`).equals(fs.readFileSync(source)),
        `app.asar contains stale ${file}; rebuild the package`);
    }
  }

  const packagedBundles = [...entries]
    .filter(entry => /^\/build\/static\/js\/[^/]+\.js$/i.test(entry))
    .sort()
    .map(entry => ({ name: path.posix.basename(entry), content: extract(entry).toString('utf8') }));
  assert(packagedBundles.length > 0, 'app.asar does not contain a renderer JavaScript bundle under build/static/js');
  assertRendererMarkers(packagedBundles, 'app.asar renderer');

  if (buildDir && fs.existsSync(buildDir)) {
    const buildBundles = readRendererBundlesFromDirectory(buildDir);
    const packagedNames = packagedBundles.map(bundle => bundle.name);
    const buildNames = buildBundles.map(bundle => bundle.name);
    assert(JSON.stringify(packagedNames) === JSON.stringify(buildNames),
      `app.asar renderer bundle names do not match the latest build: packaged=[${packagedNames.join(', ')}], build=[${buildNames.join(', ')}]`);
    for (let index = 0; index < buildBundles.length; index++) {
      assert(packagedBundles[index].content === buildBundles[index].content,
        `app.asar contains a stale renderer bundle: ${buildBundles[index].name}`);
    }
    const builtIndex = path.join(buildDir, 'index.html');
    requireFile(builtIndex, 'build/index.html');
    assert(extract('/build/index.html').equals(fs.readFileSync(builtIndex)),
      'app.asar build/index.html does not match the latest renderer build');
  }

  return {
    asar: resolvedAsar,
    version: packagedPackage.version,
    rendererBundles: packagedBundles.length
  };
}

function verifyDist({ root = ROOT, distDir = path.join(root, 'dist'), version, buildDir = path.join(root, 'build') } = {}) {
  const resolvedDist = resolveWithinRoot(root, distDir);
  assert(fs.existsSync(resolvedDist) && fs.statSync(resolvedDist).isDirectory(),
    `Distribution directory does not exist: ${resolvedDist}`);
  const expectedVersion = version || readJson(path.join(root, 'package.json')).version;

  const asars = walkFiles(resolvedDist, file => path.basename(file).toLowerCase() === 'app.asar');
  assert(asars.length > 0, `No app.asar found under ${resolvedDist}`);

  const resolvedBuild = buildDir ? resolveWithinRoot(root, buildDir) : null;
  const asarResults = asars.map(asarFile => verifyAsar(asarFile, {
    root,
    version: expectedVersion,
    buildDir: resolvedBuild && fs.existsSync(resolvedBuild) ? resolvedBuild : null
  }));

  const manifests = fs.readdirSync(resolvedDist)
    .filter(name => /^latest(?:-[a-z0-9-]+)?\.ya?ml$/i.test(name))
    .sort();
  assert(manifests.length > 0, `No electron-updater latest*.yml manifest found in ${resolvedDist}`);
  for (const name of manifests) {
    const content = readText(path.join(resolvedDist, name), name);
    const versionPattern = new RegExp(`^version:\\s*['"]?${escapeRegExp(expectedVersion)}['"]?\\s*$`, 'm');
    assert(versionPattern.test(content), `${name} does not declare version ${expectedVersion}`);
  }

  return {
    distDir: resolvedDist,
    version: expectedVersion,
    asarFiles: asarResults.length,
    manifests
  };
}

function usage() {
  return [
    'Usage: node scripts/verify-release.js [options]',
    '',
    'Options:',
    '  --tag <tag>          Verify a release tag matches package.json (default: RELEASE_TAG)',
    '  --build              Verify build/ contains current main-process and renderer output',
    '  --build-dir <path>   Build directory for --build / app.asar comparison (default: build)',
    '  --dist <path>        Verify app.asar files and latest*.yml manifests under a dist directory',
    '  --asar <path>        Verify one packaged app.asar (repeatable)',
    '  --root <path>        Project root to verify (default: repository root)',
    '  -h, --help           Show this help'
  ].join('\n');
}

function parseArgs(argv) {
  const options = {
    root: ROOT,
    tag: process.env.RELEASE_TAG || null,
    build: false,
    buildDir: null,
    distDir: null,
    asars: []
  };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    const nextValue = () => {
      const value = argv[++index];
      if (!value) throw new Error(`${argument} requires a value`);
      return value;
    };
    if (argument === '--root') options.root = path.resolve(nextValue());
    else if (argument === '--tag') options.tag = nextValue();
    else if (argument === '--build') options.build = true;
    else if (argument === '--build-dir') options.buildDir = nextValue();
    else if (argument === '--dist') options.distDir = nextValue();
    else if (argument === '--asar') options.asars.push(nextValue());
    else if (argument === '--help' || argument === '-h') options.help = true;
    else throw new Error(`Unknown option: ${argument}`);
  }
  return options;
}

function runCli(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(usage());
    return null;
  }

  const release = verifyRelease({ root: options.root, tag: options.tag });
  const results = { release };
  const buildDirectory = options.buildDir
    ? resolveWithinRoot(options.root, options.buildDir)
    : path.join(options.root, 'build');

  if (options.build) {
    results.build = verifyBuild({ root: options.root, buildDir: buildDirectory });
  }
  if (options.asars.length > 0) {
    results.asars = options.asars.map(file => verifyAsar(resolveWithinRoot(options.root, file), {
      root: options.root,
      version: release.version,
      buildDir: fs.existsSync(buildDirectory) ? buildDirectory : null
    }));
  }
  if (options.distDir) {
    results.dist = verifyDist({
      root: options.root,
      distDir: options.distDir,
      version: release.version,
      buildDir: buildDirectory
    });
    if (process.platform === 'darwin') {
      results.macSignatures = verifyMacAppSignatures(resolveWithinRoot(options.root, options.distDir));
    }
  }

  console.log(`Release verification passed for LEP ${release.version} (mac bundleVersion ${release.bundleVersion}).`);
  if (results.build) {
    console.log(`  build: ${results.build.mainFiles} main files, ${results.build.rendererBundles} renderer bundle(s)`);
  }
  for (const result of results.asars || []) {
    console.log(`  asar: ${path.relative(options.root, result.asar)} (version ${result.version}, ${result.rendererBundles} renderer bundle(s))`);
  }
  if (results.dist) {
    console.log(`  dist: ${results.dist.asarFiles} app.asar file(s), ${results.dist.manifests.length} update manifest(s)`);
  }
  if (results.macSignatures) {
    console.log(`  mac signatures: ${results.macSignatures.verified} app bundle(s) verified`);
  }
  return results;
}

if (require.main === module) {
  try {
    runCli();
  } catch (error) {
    console.error(`Release verification failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  RENDERER_MARKERS,
  REQUIRED_SOURCE_FILES,
  normalizeAsarEntry,
  parseArgs,
  runCli,
  verifyAsar,
  verifyBuild,
  verifyDist,
  verifyMacAppSignatures,
  verifyRelease
};
