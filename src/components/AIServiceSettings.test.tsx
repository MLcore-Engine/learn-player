import React, { useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ApiKeySettings from './ApiKeySettings';
import type { SaveApiKeyPayload, SaveApiKeyResult } from '../types/ipc';

const originalUrl = 'https://api.stepfun.com/v1/chat/completions';

function Settings({ onSave }: { onSave: (payload: SaveApiKeyPayload) => Promise<SaveApiKeyResult> }) {
  const [apiKey, setApiKey] = useState('');
  const [modelUrl, setModelUrl] = useState(originalUrl);
  return <ApiKeySettings
    isVisible
    apiKey={apiKey}
    modelUrl={modelUrl}
    storedApiKeyStatus="已设置"
    configSource={{ apiKey: 'store', modelUrl: 'store' }}
    onApiKeyChange={setApiKey}
    onModelUrlChange={setModelUrl}
    onSave={onSave}
    onRefresh={async () => {}}
    onCancel={() => {}}
  />;
}

it('saves only a changed URL and leaves the stored credential untouched', async () => {
  const save = jest.fn().mockResolvedValue({ success: true });
  render(<Settings onSave={save} />);
  expect(screen.getByRole('button', { name: '保存设置' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('API 地址'), { target: { value: 'https://example.test/v1/chat/completions' } });
  fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ modelUrl: 'https://example.test/v1/chat/completions' }));
  expect(await screen.findByText('设置已保存。')).toBeInTheDocument();
});

it('requires an explicit confirmation before clearing a saved key', async () => {
  const save = jest.fn().mockResolvedValue({ success: true });
  render(<Settings onSave={save} />);
  fireEvent.click(screen.getByRole('button', { name: '清除密钥' }));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '撤销' }));
  expect(screen.getByRole('button', { name: '保存设置' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '清除密钥' }));
  fireEvent.click(screen.getByRole('button', { name: '确认清除并保存' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ clearApiKey: true }));
  expect(await screen.findByText('已清除本机保存的 API Key。')).toBeInTheDocument();
});

it('validates URL changes and lets the user retry an unsuccessful save', async () => {
  const save = jest.fn().mockResolvedValue({ success: false, error: '安全存储不可用' });
  render(<Settings onSave={save} />);
  const url = screen.getByLabelText('API 地址');
  fireEvent.change(url, { target: { value: 'invalid' } });
  expect(screen.getByRole('button', { name: '保存设置' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '恢复默认' }));
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'new-test-key' } });
  fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
  expect(await screen.findByText('安全存储不可用')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '保存设置' })).toBeEnabled();
});
