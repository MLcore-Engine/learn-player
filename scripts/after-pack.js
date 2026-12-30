'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function findAppBundle(appOutDir, productFilename) {
  if (productFilename) {
    const expected = path.join(appOutDir, `${productFilename}.app`);
    if (fs.existsSync(expected)) return expected;
  }

  const entry = fs.readdirSync(appOutDir, { withFileTypes: true })
    .find(candidate => candidate.isDirectory() && candidate.name.endsWith('.app'));
  if (!entry) throw new Error(`No .app bundle found in ${appOutDir}`);
  return path.join(appOutDir, entry.name);
}

function removeCodesignDetritus(appPath) {
  for (const attribute of ['com.apple.FinderInfo', 'com.apple.ResourceFork']) {
    try {
      execFileSync('/usr/bin/xattr', ['-dr', attribute, appPath], { stdio: 'ignore' });
    } catch (_) {
      // The attribute is absent on clean build artifacts; codesign validates the rest.
    }
  }
}

function adhocSignApp(appPath) {
  removeCodesignDetritus(appPath);
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
}

async function afterPack(context) {
  if (process.platform !== 'darwin' || context.electronPlatformName !== 'darwin') return;

  const options = context.packager?.platformSpecificBuildOptions || {};
  if (options.sign === false) return;

  const productFilename = context.packager?.appInfo?.productFilename || 'LEP';
  const appPath = findAppBundle(context.appOutDir, productFilename);
  console.log(`[after-pack] applying fallback ad-hoc signature to ${appPath}`);
  adhocSignApp(appPath);
}

module.exports = afterPack;
module.exports.adhocSignApp = adhocSignApp;
module.exports.findAppBundle = findAppBundle;
