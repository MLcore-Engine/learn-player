import { useEffect, useCallback, useRef } from 'react';
import { useApiKey as useApiKeyContext } from '../contexts/AppContext';
import { ipcClient } from '../services/ipcClient';
import type { SaveApiKeyPayload, SaveApiKeyResult } from '../types/ipc';
import type { ApiKeyState } from '../types/state';

export interface UseApiKeyResult {
  apiKey: string;
  modelUrl: string;
  showInput: boolean;
  status: string;
  configSource: ApiKeyState['configSource'];
  setApiKey: (apiKey: string) => void;
  setModelUrl: (modelUrl: string) => void;
  setShowInput: (show: boolean) => void;
  saveApiKey: (payload: SaveApiKeyPayload) => Promise<SaveApiKeyResult>;
  fetchApiKey: () => Promise<void>;
}

const errorMessage = (error: unknown): string => {
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return '请稍后重试';
};

export const useApiKey = (): UseApiKeyResult => {
  const {
    apiKey, modelUrl, showInput, status, configSource,
    setApiKey, setModelUrl, setShowInput, setStatus, setConfigSource
  } = useApiKeyContext();
  const requestRef = useRef(0);

  const fetchApiKey = useCallback(async (): Promise<void> => {
    const request = ++requestRef.current;
    if (!ipcClient.isAvailable()) {
      setStatus('获取失败：Electron API 不可用');
      return;
    }
    setStatus('正在获取...');
    try {
      const result = await ipcClient.getApiKey();
      if (request !== requestRef.current) return;
      if (!result?.success) {
        setStatus(`获取失败：${result?.error || '未知错误'}`);
        return;
      }
      setStatus(result.hasApiKey ? (result.warning ? `已设置（${result.warning}）` : '已设置') : '未设置');
      setModelUrl(result.modelUrl || '');
      setConfigSource(result.source || { apiKey: 'default', modelUrl: 'default' });
    } catch (error) {
      if (request !== requestRef.current) return;
      const message = errorMessage(error);
      setStatus(message.includes('Rate limit exceeded') ? '请求过于频繁，请稍后再试' : `获取失败：${message}`);
    }
  }, [setStatus, setModelUrl, setConfigSource]);

  const saveApiKey = useCallback(async (payload: SaveApiKeyPayload): Promise<SaveApiKeyResult> => {
    if (!ipcClient.isAvailable()) return { success: false, error: 'Electron API 不可用' };
    try {
      const result = await ipcClient.saveApiKey(payload);
      if (result.success) {
        setApiKey('');
        await fetchApiKey();
      }
      return result;
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  }, [setApiKey, fetchApiKey]);

  useEffect(() => {
    void fetchApiKey();
    const request = requestRef;
    return () => { request.current++; };
  }, [fetchApiKey]);

  useEffect(() => {
    if (!ipcClient.isAvailable()) return;
    return ipcClient.onOpenApiKeySettings(() => {
      if (showInput) return;
      setApiKey('');
      setShowInput(true);
      void fetchApiKey();
    });
  }, [fetchApiKey, setApiKey, setShowInput, showInput]);

  return {
    apiKey, modelUrl, showInput, status, configSource,
    setApiKey, setModelUrl, setShowInput, saveApiKey, fetchApiKey
  };
};

export default useApiKey;
