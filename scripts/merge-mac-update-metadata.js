// Merge the separate arm64 and x64 electron-builder manifests so Electron
// Updater can select the ZIP for the current Mac architecture.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const yaml = require('js-yaml');
const { version } = require('../package.json');

const artifacts = path.resolve(process.argv[2] || 'artifacts');

function readManifest(architecture) {
  const directory = path.join(artifacts, `macos-${architecture}`);
  const manifest = yaml.load(fs.readFileSync(path.join(directory, 'latest-mac.yml'), 'utf8'));
  if (manifest.version !== version || !Array.isArray(manifest.files)) {
    throw new Error(`Invalid ${architecture} update manifest for ${version}`);
  }
  if (!manifest.files.some(file => file.url.endsWith('.zip')) || !manifest.files.some(file => file.url.endsWith('.dmg'))) {
    throw new Error(`Missing ${architecture} ZIP or DMG in update manifest`);
  }
  for (const file of manifest.files) {
    if (file.url !== path.basename(file.url)) throw new Error(`Invalid asset name: ${file.url}`);
    const asset = fs.readFileSync(path.join(directory, file.url));
    const sha512 = crypto.createHash('sha512').update(asset).digest('base64');
    if (asset.length !== file.size || sha512 !== file.sha512) {
      throw new Error(`Update manifest does not match ${file.url}`);
    }
  }
  return manifest;
}

const arm64 = readManifest('arm64');
const x64 = readManifest('x64');
const files = [...arm64.files, ...x64.files];
if (new Set(files.map(file => file.url)).size !== files.length) {
  throw new Error('Duplicate macOS release asset name');
}
fs.writeFileSync(path.join(artifacts, 'latest-mac.yml'), yaml.dump({ ...arm64, files }));
console.log(`Merged macOS update manifest for ${version}: ${files.map(file => file.url).join(', ')}`);
