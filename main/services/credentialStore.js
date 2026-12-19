const crypto = require('crypto');
const { safeStorage } = require('electron');

const SAFE_STORAGE_KEY = 'safeStorageApiKey';
const LEGACY_STORAGE_KEY = 'encryptedApiKey';
const LEGACY_ALGORITHM = 'aes-256-cbc';
// Only used to read the old demo format. New values never use this key/IV.
const LEGACY_SECRET = crypto.createHash('sha256').update('lep-very-secret-key-replace-me').digest('base64').substring(0, 32);
const LEGACY_IV = Buffer.from('lepinitialvector', 'utf8');
const DEFAULT_AI_MODEL_URL = 'https://api.stepfun.com/v1/chat/completions';
const LEGACY_AI_MODEL_URLS = new Set(['https://open.bigmodel.cn/api/paas/v4/chat/completions']);

function getEnvValue(keys) {
  for (const key of keys) {
    const value = process.env[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function normalizeModelUrl(rawUrl) {
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!url) return '';
  if (LEGACY_AI_MODEL_URLS.has(url)) return DEFAULT_AI_MODEL_URL;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (/(^|\.)bigmodel\.cn$/.test(parsed.hostname)) return DEFAULT_AI_MODEL_URL;
  } catch (_) {
    return '';
  }
  return url;
}

function decryptLegacy(encryptedHex) {
  const decipher = crypto.createDecipheriv(LEGACY_ALGORITHM, Buffer.from(LEGACY_SECRET), LEGACY_IV);
  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

function assertSafeStorageAvailable() {
  if (!safeStorage || typeof safeStorage.encryptString !== 'function' || typeof safeStorage.decryptString !== 'function'
    || typeof safeStorage.isEncryptionAvailable !== 'function') {
    throw new Error('Electron safeStorage 不可用，无法安全保存 API Key');
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('系统安全存储当前不可用，请解锁系统密钥链后重试');
  }
}

function encryptSafe(apiKey) {
  assertSafeStorageAvailable();
  return safeStorage.encryptString(apiKey).toString('base64');
}

function decryptSafe(encryptedBase64) {
  assertSafeStorageAvailable();
  return safeStorage.decryptString(Buffer.from(encryptedBase64, 'base64'));
}

function restorePreviousSecureValue(store, previous) {
  if (previous === undefined || previous === null) store.delete(SAFE_STORAGE_KEY);
  else store.set(SAFE_STORAGE_KEY, previous);
}

/** Persist and verify first; only a verified round trip may remove the old value. */
function migrateLegacyValue(store, apiKey) {
  const previous = store.get(SAFE_STORAGE_KEY);
  let encrypted;
  try {
    encrypted = encryptSafe(apiKey);
    store.set(SAFE_STORAGE_KEY, encrypted);
    if (store.get(SAFE_STORAGE_KEY) !== encrypted || decryptSafe(encrypted) !== apiKey) {
      throw new Error('安全存储校验失败');
    }
    store.delete(LEGACY_STORAGE_KEY);
    return true;
  } catch (_) {
    try { restorePreviousSecureValue(store, previous); } catch (_) {}
    return false;
  }
}

function resolveAiConfig(store) {
  let storedApiKey = null;
  let credentialStorage = 'none';
  let warning = null;
  const encryptedApiKey = store.get(SAFE_STORAGE_KEY);
  const legacyApiKey = store.get(LEGACY_STORAGE_KEY);

  if (encryptedApiKey) {
    try {
      storedApiKey = decryptSafe(encryptedApiKey);
      credentialStorage = 'safeStorage';
    } catch (_) {
      if (!legacyApiKey) {
        throw new Error('安全存储中的 API Key 无法解密，原配置已保留；请在设置中重新输入 API Key');
      }
      warning = '安全存储读取失败，正在尝试迁移仍保留的旧配置';
    }
  }

  if (!storedApiKey && legacyApiKey) {
    let legacyPlain = null;
    try {
      legacyPlain = decryptLegacy(legacyApiKey);
    } catch (_) {
      throw new Error('旧 API Key 无法解密，原配置已保留；请在设置中重新输入 API Key');
    }
    if (migrateLegacyValue(store, legacyPlain)) {
      storedApiKey = legacyPlain;
      credentialStorage = 'safeStorage';
      warning = null;
    } else {
      // Keep the old credential usable without deleting it. The status surfaced
      // to the renderer explains that migration has not completed.
      storedApiKey = legacyPlain;
      credentialStorage = 'legacy';
      warning = '旧 API Key 仍可使用，但安全存储迁移未完成，原配置已保留';
    }
  }

  // A previous process may have written the secure value but failed to delete
  // the legacy one. Remove it only when both values represent the same key.
  if (storedApiKey && credentialStorage === 'safeStorage' && store.get(LEGACY_STORAGE_KEY)) {
    try {
      if (decryptLegacy(store.get(LEGACY_STORAGE_KEY)) === storedApiKey) store.delete(LEGACY_STORAGE_KEY);
      else warning = '检测到不同的旧 API Key 配置，已保留该配置以避免凭证丢失';
    } catch (_) {
      warning = '旧 API Key 配置无法校验，已保留该配置以避免凭证丢失';
    }
  }

  const storedModelUrlRaw = store.get('modelUrl');
  const storedModelUrl = normalizeModelUrl(storedModelUrlRaw);
  if (typeof storedModelUrlRaw === 'string' && storedModelUrlRaw.trim() && storedModelUrl !== storedModelUrlRaw.trim()) {
    store.set('modelUrl', storedModelUrl || DEFAULT_AI_MODEL_URL);
  }
  const envApiKey = getEnvValue(['AI_API_KEY', 'STEP_API_KEY', 'REACT_APP_STEP_API_KEY']);
  const envModelUrl = normalizeModelUrl(getEnvValue(['AI_MODEL_URL', 'STEP_API_URL', 'REACT_APP_STEP_API_URL']));
  const apiKeySource = storedApiKey ? 'store' : envApiKey ? 'env' : 'default';
  const modelUrlSource = storedModelUrl ? 'store' : envModelUrl ? 'env' : 'default';
  if (!storedApiKey && credentialStorage === 'none' && envApiKey) credentialStorage = 'env';

  return {
    apiKey: storedApiKey || envApiKey || null,
    modelUrl: storedModelUrl || envModelUrl || DEFAULT_AI_MODEL_URL,
    source: { apiKey: apiKeySource, modelUrl: modelUrlSource },
    credentialStorage,
    warning
  };
}

function getApiKeyStatus(store) {
  const { apiKey, ...status } = resolveAiConfig(store);
  return { success: true, hasApiKey: Boolean(apiKey), ...status };
}

function saveApiKey(store, payload) {
  const { apiKey, modelUrl, clearApiKey } = typeof payload === 'string' ? { apiKey: payload } : (payload || {});
  if (apiKey !== undefined && apiKey !== null && typeof apiKey !== 'string') {
    throw new Error('API Key 必须是字符串');
  }
  const nextKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  const normalizedModelUrl = typeof modelUrl === 'string' ? normalizeModelUrl(modelUrl) : undefined;
  if (typeof modelUrl === 'string' && modelUrl.trim() && !normalizedModelUrl) {
    throw new Error('请输入有效的 HTTP 或 HTTPS API 地址');
  }
  if (clearApiKey === true && nextKey) {
    throw new Error('不能同时更新和清除 API Key');
  }
  let warning = null;

  if (clearApiKey === true) {
    // Clearing credentials requires a separate, explicit user action.
    store.delete(SAFE_STORAGE_KEY);
    store.delete(LEGACY_STORAGE_KEY);
  } else if (nextKey) {
    const encrypted = encryptSafe(nextKey);
    const previous = store.get(SAFE_STORAGE_KEY);
    try {
      store.set(SAFE_STORAGE_KEY, encrypted);
      if (store.get(SAFE_STORAGE_KEY) !== encrypted || decryptSafe(encrypted) !== nextKey) {
        throw new Error('安全存储校验失败');
      }
    } catch (_) {
      try { restorePreviousSecureValue(store, previous); } catch (_) {}
      throw new Error('API Key 安全保存失败，原配置已保留');
    }
    try {
      store.delete(LEGACY_STORAGE_KEY);
    } catch (_) {
      warning = '新 API Key 已安全保存，但旧配置未能删除，已保留旧值';
    }
  }

  if (normalizedModelUrl !== undefined) {
    if (normalizedModelUrl) store.set('modelUrl', normalizedModelUrl);
    else store.delete('modelUrl');
  }
  return { success: true, warning };
}

function redactSecret(message, secret) {
  const text = typeof message === 'string' ? message : String(message || '未知错误');
  return secret ? text.split(secret).join('[redacted]') : text;
}

module.exports = {
  DEFAULT_AI_MODEL_URL,
  normalizeModelUrl,
  resolveAiConfig,
  getApiKeyStatus,
  saveApiKey,
  redactSecret
};
