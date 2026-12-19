const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.ts', '.avi', '.flv', '.wmv']);
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.flac', '.opus', '.m4a', '.ogg', '.aac']);
const AUTHORIZATION_TTL_MS = 12 * 60 * 60 * 1000;
const MEDIA_TOKEN_TTL_MS = 8 * 60 * 60 * 1000;
const MAX_MEDIA_TOKENS = 256;
const MAX_AUDIO_BYTES = 64 * 1024 * 1024;
const GENERATED_AUDIO_NAME = /^tts_\d+_[a-z0-9]+\.(?:mp3|wav|flac|opus|m4a|ogg|aac)$/i;
const TRANSCODE_NAME = /^[a-f0-9]{20}\.(?:mp4|webm)$/;

let authorizedBySender = new WeakMap();
const cleanedSenders = new WeakSet();
const mediaTokens = new Map();
// Only files written by generateTTS in this process may be newly attached to a
// story. Historical story rows remain readable through the database fallback.
const generatedAudioFiles = new Map();

function normalizeAbsolutePath(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim() || !path.isAbsolute(filePath)) {
    throw new Error('必须使用绝对文件路径');
  }
  return path.resolve(filePath);
}

function samePath(left, right) {
  if (process.platform === 'win32') return left.toLowerCase() === right.toLowerCase();
  return left === right;
}

function isSystemPathAlias(resolved, realPath) {
  if (process.platform !== 'darwin') return false;
  return [['/var', '/private/var'], ['/tmp', '/private/tmp']]
    .some(([alias, canonical]) => (resolved === alias || resolved.startsWith(`${alias}/`))
      && realPath === canonical + resolved.slice(alias.length));
}

async function inspectFile(filePath, { rejectSymlink = false, extensions = null } = {}) {
  const resolved = normalizeAbsolutePath(filePath);
  if (rejectSymlink) {
    const linkStat = await fs.promises.lstat(resolved);
    if (linkStat.isSymbolicLink()) throw new Error('不允许使用符号链接');
  }
  // Resolve system path aliases (for example /var -> /private/var on macOS),
  // but reject user-created symlinked directories for protected file reads.
  const realPath = await fs.promises.realpath(resolved);
  if (rejectSymlink && !samePath(realPath, resolved) && !isSystemPathAlias(resolved, realPath)) {
    throw new Error('不允许通过符号链接或目录链接访问文件');
  }
  const stat = await fs.promises.stat(realPath);
  if (!stat.isFile()) throw new Error('目标不是普通文件');
  if (extensions && !extensions.has(path.extname(realPath).toLowerCase())) throw new Error('不支持的文件类型');
  return { path: realPath, stat };
}

function senderAuthorizations(sender) {
  let entries = authorizedBySender.get(sender);
  if (!entries) {
    entries = new Map();
    authorizedBySender.set(sender, entries);
  }
  return entries;
}

function pruneExpired(map, now) {
  for (const [key, value] of map) {
    if (value.expiresAt <= now) map.delete(key);
  }
}

function attachSenderCleanup(sender) {
  if (!sender || cleanedSenders.has(sender)) return;
  cleanedSenders.add(sender);
  if (typeof sender.once === 'function') {
    sender.once('destroyed', () => {
      for (const [token, grant] of mediaTokens) {
        if (grant.sender === sender) mediaTokens.delete(token);
      }
    });
  }
}

async function authorizeMediaPath(filePath, sender) {
  const inspected = await inspectFile(filePath, { extensions: VIDEO_EXTENSIONS });
  attachSenderCleanup(sender);
  senderAuthorizations(sender).set(inspected.path, { expiresAt: Date.now() + AUTHORIZATION_TTL_MS });
  return inspected.path;
}

function isDatabaseMediaPath(db, candidate, original) {
  if (!db || typeof db.prepare !== 'function') return false;
  try {
    return Boolean(db.prepare(`
      SELECT 1 FROM video_progress WHERE video_id = ?
      UNION ALL SELECT 1 FROM video_relocations WHERE current_path = ?
      LIMIT 1
    `).get(candidate, candidate) || db.prepare(`
      SELECT 1 FROM video_progress WHERE video_id = ?
      UNION ALL SELECT 1 FROM video_relocations WHERE current_path = ?
      LIMIT 1
    `).get(original, original));
  } catch (_) {
    return false;
  }
}

function isControlledTranscodeSync(realPath, cacheDir) {
  if (!cacheDir) return false;
  try {
    const root = fs.realpathSync(path.resolve(cacheDir));
    return path.dirname(realPath) === root && TRANSCODE_NAME.test(path.basename(realPath));
  } catch (_) {
    return false;
  }
}

function isMediaPathAuthorizedSync(filePath, sender, { db = null, cacheDir = null } = {}) {
  try {
    const original = normalizeAbsolutePath(filePath);
    const realPath = fs.realpathSync(original);
    if (!fs.statSync(realPath).isFile() || !VIDEO_EXTENSIONS.has(path.extname(realPath).toLowerCase())) return false;
    const authorization = authorizedBySender.get(sender)?.get(realPath);
    if (authorization && authorization.expiresAt > Date.now()) return true;
    if (isControlledTranscodeSync(realPath, cacheDir)) return true;
    return isDatabaseMediaPath(db, realPath, original);
  } catch (_) {
    return false;
  }
}

async function isMediaPathAuthorized(filePath, sender, options = {}) {
  return isMediaPathAuthorizedSync(filePath, sender, options);
}

/** Tokens are bearer capabilities, but are random, short-lived and bound to one canonical path. */
async function issueMediaToken(filePath, sender, { expiresInMs = MEDIA_TOKEN_TTL_MS } = {}) {
  // The caller has already authorized this media. Store the canonical target
  // so a user-selected symlink cannot later be swapped to another file.
  const inspected = await inspectFile(filePath, { extensions: VIDEO_EXTENSIONS });
  const now = Date.now();
  pruneExpired(mediaTokens, now);
  if (mediaTokens.size >= MAX_MEDIA_TOKENS) mediaTokens.delete(mediaTokens.keys().next().value);
  const token = crypto.randomBytes(32).toString('base64url');
  mediaTokens.set(token, {
    path: inspected.path,
    sender,
    expiresAt: now + Math.max(1000, Number(expiresInMs) || MEDIA_TOKEN_TTL_MS)
  });
  return token;
}

function resolveMediaToken(token) {
  if (typeof token !== 'string' || !token || token.length > 256) return null;
  const grant = mediaTokens.get(token);
  if (!grant) return null;
  if (grant.expiresAt <= Date.now()) {
    mediaTokens.delete(token);
    return null;
  }
  return grant;
}

async function openRegularFile(filePath, { maxBytes = Infinity } = {}) {
  const resolved = normalizeAbsolutePath(filePath);
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  const handle = await fs.promises.open(resolved, flags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('目标不是普通文件');
    if (stat.size > maxBytes) throw new Error('文件过大');
    const realPath = await fs.promises.realpath(resolved);
    if (!samePath(realPath, resolved)) throw new Error('不允许使用符号链接');
    return { handle, path: realPath, size: stat.size };
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

async function openMediaFile(filePath) {
  const resolved = normalizeAbsolutePath(filePath);
  await inspectFile(resolved, { rejectSymlink: true, extensions: VIDEO_EXTENSIONS });
  return openRegularFile(resolved);
}

function isDatabaseAudioPath(db, candidate, original) {
  if (!db || typeof db.prepare !== 'function') return false;
  try {
    return Boolean(db.prepare('SELECT 1 FROM stories WHERE audio_path = ? OR audio_path = ? LIMIT 1')
      .get(candidate, original));
  } catch (_) {
    return false;
  }
}

function inspectControlledAudioFileSync(filePath, storiesDir) {
  if (!storiesDir) throw new Error('应用音频目录不可用');
  const original = normalizeAbsolutePath(filePath);
  const linkStat = fs.lstatSync(original);
  if (linkStat.isSymbolicLink()) throw new Error('不允许使用符号链接');
  const realPath = fs.realpathSync(original);
  if (!samePath(realPath, original) && !isSystemPathAlias(original, realPath)) {
    throw new Error('不允许通过符号链接或目录链接访问文件');
  }
  const stat = fs.statSync(realPath);
  if (!stat.isFile()) throw new Error('目标不是普通文件');
  if (!AUDIO_EXTENSIONS.has(path.extname(realPath).toLowerCase())) throw new Error('不支持的文件类型');
  const root = fs.realpathSync(path.resolve(storiesDir));
  if (path.dirname(realPath) !== root || !GENERATED_AUDIO_NAME.test(path.basename(realPath))) {
    throw new Error('只能使用应用生成目录中的故事音频');
  }
  return { path: realPath, stat };
}

function sameFileIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino
    && left.size === right.size && left.mtimeMs === right.mtimeMs;
}

/** Record the exact file produced by generateTTS, not merely a matching name. */
function registerGeneratedAudioFile(filePath, { storiesDir } = {}) {
  const inspected = inspectControlledAudioFileSync(filePath, storiesDir);
  generatedAudioFiles.set(inspected.path, {
    dev: inspected.stat.dev,
    ino: inspected.stat.ino,
    size: inspected.stat.size,
    mtimeMs: inspected.stat.mtimeMs
  });
  return inspected;
}

function resolveGeneratedAudioFile(filePath, { storiesDir } = {}) {
  const inspected = inspectControlledAudioFileSync(filePath, storiesDir);
  const generated = generatedAudioFiles.get(inspected.path);
  if (!generated || !sameFileIdentity(generated, inspected.stat)) {
    throw new Error('音频不是本次应用生成的 TTS 输出，请重新生成');
  }
  return inspected;
}

/** Delete only a non-symlink TTS file inside the real application stories directory. */
function deleteControlledAudioFile(filePath, { storiesDir } = {}) {
  const inspected = inspectControlledAudioFileSync(filePath, storiesDir);
  fs.unlinkSync(inspected.path);
  generatedAudioFiles.delete(inspected.path);
}

async function resolveAllowedAudioFile(filePath, { db = null, storiesDir = null } = {}) {
  const inspected = await inspectFile(filePath, { rejectSymlink: true, extensions: AUDIO_EXTENSIONS });
  if (storiesDir) {
    let root = null;
    try { root = await fs.promises.realpath(path.resolve(storiesDir)); } catch (_) {}
    if (root && path.dirname(inspected.path) === root && GENERATED_AUDIO_NAME.test(path.basename(inspected.path))) {
      return inspected;
    }
  }
  if (!isDatabaseAudioPath(db, inspected.path, normalizeAbsolutePath(filePath))) {
    throw new Error('只能读取应用生成的音频或已登记的故事音频');
  }
  return inspected;
}

async function readAllowedAudioFile(filePath, options = {}) {
  const inspected = await resolveAllowedAudioFile(filePath, options);
  const opened = await openRegularFile(inspected.path, { maxBytes: MAX_AUDIO_BYTES });
  try {
    const buffer = await opened.handle.readFile();
    if (buffer.length > MAX_AUDIO_BYTES) throw new Error('文件过大');
    return { buffer, size: buffer.length, path: opened.path };
  } finally {
    await opened.handle.close();
  }
}

function resetMediaAccess() {
  mediaTokens.clear();
  generatedAudioFiles.clear();
  authorizedBySender = new WeakMap();
}

module.exports = {
  VIDEO_EXTENSIONS,
  AUDIO_EXTENSIONS,
  authorizeMediaPath,
  isMediaPathAuthorized,
  isMediaPathAuthorizedSync,
  issueMediaToken,
  resolveMediaToken,
  openMediaFile,
  registerGeneratedAudioFile,
  resolveGeneratedAudioFile,
  deleteControlledAudioFile,
  resolveAllowedAudioFile,
  readAllowedAudioFile,
  resetMediaAccess
};
