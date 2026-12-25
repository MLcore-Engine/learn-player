#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const BUILD_DIR = path.join(ROOT, 'build');
const DIST_DIR = path.join(ROOT, 'dist');

function isTestFile(source, mainRoot) {
  const relative = path.relative(mainRoot, source);
  if (!relative) return false;
  const segments = relative.split(path.sep);
  return segments.includes('__tests__') || segments.includes('tests') ||
    /\.(?:test|spec)\.(?:c|m)?js$/i.test(relative);
}

/**
 * Assemble the production Electron build without Unix-only shell commands.
 * The renderer must already have been generated into build/ by build:web.
 */
function prepareBuild({ root = ROOT, buildDir = path.join(root, 'build') } = {}) {
  const webIndex = path.join(buildDir, 'index.html');
  if (!fs.existsSync(webIndex)) {
    throw new Error('Renderer build output is missing: build/index.html. Run npm run build:web first.');
  }

  const sourceMain = path.join(root, 'main');
  const targetMain = path.join(buildDir, 'main');
  if (!fs.existsSync(sourceMain)) throw new Error('Main-process source directory is missing: main/');

  fs.rmSync(targetMain, { recursive: true, force: true });
  fs.cpSync(sourceMain, targetMain, {
    recursive: true,
    filter: source => !isTestFile(source, sourceMain)
  });

  for (const file of ['main.js', 'preload.js']) {
    const source = path.join(root, file);
    if (!fs.existsSync(source)) throw new Error(`Required Electron entry file is missing: ${file}`);
    fs.copyFileSync(source, path.join(buildDir, file));
  }

  console.log(`Prepared Electron build in ${path.relative(root, buildDir)}/`);
}

function clean({ root = ROOT } = {}) {
  fs.rmSync(path.join(root, 'build'), { recursive: true, force: true });
  fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true });
  console.log('Removed build/ and dist/');
}

function main(argv = process.argv.slice(2)) {
  if (argv.includes('--clean')) {
    clean();
    return;
  }
  prepareBuild();
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`Build preparation failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { BUILD_DIR, DIST_DIR, clean, prepareBuild };
