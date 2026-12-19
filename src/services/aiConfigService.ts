import { ipcClient } from './ipcClient';
import type { ApiKeyResult } from '../types/ipc';

export interface ResolveAiConfigOptions {
  apiKey?: string;
  apiUrl?: string;
  model?: string;
  requireApiKey?: boolean;
}

export interface ConfigSource {
  apiKey: string;
  modelUrl: string;
}

export interface ResolvedAiConfig {
  /** Electron 模式下恒为空；凭证始终留在主进程。 */
  apiKey: string;
  apiUrl: string;
  model: string;
  source: ConfigSource;
  hasApiKey: boolean;
}

export const resolveAiConfig = async ({
  apiKey = '',
  apiUrl = '',
  model = '',
  requireApiKey = true
}: ResolveAiConfigOptions = {}): Promise<ResolvedAiConfig> => {
  const electronMode = ipcClient.isAvailable();
  let resolvedApiKey = electronMode ? '' : apiKey;
  let resolvedApiUrl = apiUrl || 'https://api.stepfun.com/v1/chat/completions';
  let source: ConfigSource = { apiKey: 'local', modelUrl: 'local' };
  let hasApiKey = Boolean(resolvedApiKey);

  if (electronMode) {
    const response = (await ipcClient.getApiKey()) as ApiKeyResult | null;
    if (response && response.success === false) {
      throw new Error(response.error || '获取API Key失败，请检查设置');
    }
    if (response) {
      hasApiKey = response.hasApiKey === true;
      resolvedApiUrl = response.modelUrl || resolvedApiUrl;
      source = response.source || source;
    }
  }

  if (requireApiKey && !hasApiKey) {
    throw new Error('未设置API Key');
  }

  return {
    apiKey: resolvedApiKey,
    apiUrl: resolvedApiUrl,
    model,
    source,
    hasApiKey
  };
};

export default resolveAiConfig;
