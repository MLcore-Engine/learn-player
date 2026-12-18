/**
 * Guards the main-process module graph.
 *
 * The packaged app keeps the same layout as the repo (main.js at the root,
 * everything else under main/), so a relative require that resolves here also
 * resolves inside app.asar. This test would have caught the packaged-only
 * failure `Cannot find module './database'` from main.js.
 *
 * @jest-environment node
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function collectJsFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJsFiles(full, acc);
    else if (entry.name.endsWith('.js')) acc.push(full);
  }
  return acc;
}

function extractRelativeRequires(source) {
  const requires = [];
  const re = /require\(\s*(['"])(\.[^'"]*)\1\s*\)/g;
  let match;
  while ((match = re.exec(source)) !== null) requires.push(match[2]);
  return requires;
}

function resolves(fromFile, specifier) {
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base,
    `${base}.js`,
    `${base}.json`,
    path.join(base, 'index.js')
  ];
  return candidates.some((candidate) => {
    try {
      return fs.statSync(candidate).isFile();
    } catch (_) {
      return false;
    }
  });
}

describe('main-process require graph', () => {
  const productionFiles = [
    path.join(ROOT, 'main.js'),
    path.join(ROOT, 'preload.js'),
    ...collectJsFiles(path.join(ROOT, 'main')).filter((file) => !file.endsWith('.test.js'))
  ];

  it('finds production files to check', () => {
    expect(productionFiles.length).toBeGreaterThan(8);
    expect(productionFiles).toContain(path.join(ROOT, 'main.js'));
  });

  it('resolves every relative require in production main-process files', () => {
    const broken = [];
    for (const file of productionFiles) {
      const source = fs.readFileSync(file, 'utf8');
      for (const specifier of extractRelativeRequires(source)) {
        if (!resolves(file, specifier)) {
          broken.push(`${path.relative(ROOT, file)} -> ${specifier}`);
        }
      }
    }
    expect(broken).toEqual([]);
  });

  it('keeps main.js pointing at the main/ subtree for packaged modules', () => {
    const source = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
    expect(source).toContain("require('./main/database')");
    expect(source).toContain("require('./main/ipc')");
    expect(source).toContain("require('./main/services/videoServer')");
  });
});
