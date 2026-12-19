import React from 'react';
import type { ApiKeyState } from '../types/state';

export interface ApiKeySettingsProps {
  isVisible: boolean;
  apiKey: string;
  modelUrl: string;
  storedApiKeyStatus: string;
  configSource?: ApiKeyState['configSource'];
  onApiKeyChange: (value: string) => void;
  onModelUrlChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
}

const ApiKeySettings: React.FC<ApiKeySettingsProps> = ({
  isVisible,
  apiKey,
  modelUrl,
  storedApiKeyStatus,
  configSource,
  onApiKeyChange,
  onModelUrlChange,
  onSave,
  onCancel
}) => {
  if (!isVisible) return null;

  const sourceLabels: Record<string, string> = {
    store: '用户设置',
    env: '环境变量',
    default: '默认',
    local: '本地'
  };
  const apiKeySourceLabel = (configSource && sourceLabels[configSource.apiKey]) || '未知';
  const modelUrlSourceLabel = (configSource && sourceLabels[configSource.modelUrl]) || '未知';

  return (
    <div
      style={{
        position: 'fixed',
        top: '20px',
        left: '50%',
        transform: 'translateX(-50%)',
        background: '#333',
        color: '#fff',
        padding: '20px',
        borderRadius: '5px',
        zIndex: 2000,
        boxShadow: '0 5px 15px rgba(0,0,0,0.3)'
      }}
    >
      <h5 style={{ marginTop: 0, marginBottom: '10px', fontSize: '1.05rem' }}>设置 StepFun API</h5>
      <p>当前状态: {storedApiKeyStatus}</p>
      <p style={{ fontSize: '0.9em', color: '#bbb' }}>
        当前来源: API Key 为 {apiKeySourceLabel}，模型 URL 为 {modelUrlSourceLabel}
      </p>
      <div style={{ marginBottom: '15px' }}>
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={apiKey}
          onChange={(e) => onApiKeyChange(e.target.value)}
          placeholder="输入新的 STEP_API_KEY (留空则清除)"
          style={{ width: '320px', marginRight: '10px', padding: '8px', fontSize: '14px' }}
        />
      </div>
      <div style={{ marginBottom: '15px' }}>
        <input
          type="text"
          value={modelUrl}
          onChange={(e) => onModelUrlChange(e.target.value)}
          placeholder="输入模型 API URL（默认 https://api.stepfun.com/v1/chat/completions）"
          style={{ width: '320px', marginRight: '10px', padding: '8px', fontSize: '14px' }}
        />
      </div>
      <button onClick={onSave}>保存</button>
      <button onClick={onCancel} style={{ marginLeft: '10px' }}>取消</button>
      <p style={{ fontSize: '0.8em', marginTop: '10px', color: '#aaa' }}>
        API Key 由 Electron safeStorage 加密保存在系统密钥链中，不会返回渲染进程。旧配置仅在成功迁移并校验后删除；留空并保存可明确清除已存储的 Key。
      </p>
    </div>
  );
};

export default ApiKeySettings;
