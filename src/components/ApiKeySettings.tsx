import React, { useEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogTitle, Divider, IconButton, InputAdornment, Stack, TextField, Tooltip, Typography
} from '@mui/material';
import { ThemeProvider } from '@mui/material/styles';
import {
  CheckCircleOutline, CloseRounded, KeyOutlined, LockOutlined, RefreshRounded,
  SaveOutlined, Visibility, VisibilityOff
} from '@mui/icons-material';
import { learningTheme } from './LearningPanel';
import type { ApiKeyState } from '../types/state';
import type { SaveApiKeyPayload, SaveApiKeyResult } from '../types/ipc';

const DEFAULT_MODEL_URL = 'https://api.stepfun.com/v1/chat/completions';
const sourceLabels: Record<string, string> = {
  store: '本机设置', env: '环境变量', default: '默认配置', local: '本地配置'
};

function isValidModelUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export interface ApiKeySettingsProps {
  isVisible: boolean;
  apiKey: string;
  modelUrl: string;
  storedApiKeyStatus: string;
  configSource?: ApiKeyState['configSource'];
  onApiKeyChange: (value: string) => void;
  onModelUrlChange: (value: string) => void;
  onSave: (payload: SaveApiKeyPayload) => Promise<SaveApiKeyResult>;
  onRefresh: () => Promise<void>;
  onCancel: () => void;
}

const ApiKeySettings: React.FC<ApiKeySettingsProps> = ({
  isVisible, apiKey, modelUrl, storedApiKeyStatus, configSource,
  onApiKeyChange, onModelUrlChange, onSave, onRefresh, onCancel
}) => {
  const [showKey, setShowKey] = useState(false);
  const [urlChanged, setUrlChanged] = useState(false);
  const [clearRequested, setClearRequested] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ severity: 'success' | 'warning' | 'error'; message: string } | null>(null);

  useEffect(() => {
    if (isVisible) return;
    setShowKey(false);
    setUrlChanged(false);
    setClearRequested(false);
    setFeedback(null);
  }, [isVisible]);

  const loading = storedApiKeyStatus.startsWith('正在');
  const configured = storedApiKeyStatus.startsWith('已设置');
  const readFailed = !loading && !configured && storedApiKeyStatus !== '未设置';
  const canClear = configSource?.apiKey === 'store' || readFailed;
  const changed = clearRequested || !!apiKey.trim() || urlChanged;
  const urlError = urlChanged && !isValidModelUrl(modelUrl);
  const busy = saving || loading;
  const sourceLabel = configSource ? sourceLabels[configSource.apiKey] || '未知来源' : '未知来源';
  const statusLabel = loading ? '读取中' : configured ? '已配置' : readFailed ? '读取失败' : '未配置';

  const changeUrl = (value: string) => {
    setFeedback(null);
    setUrlChanged(true);
    onModelUrlChange(value);
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !changed || urlError) return;
    setSaving(true);
    setFeedback(null);
    const payload: SaveApiKeyPayload = {};
    if (clearRequested) payload.clearApiKey = true;
    else if (apiKey.trim()) payload.apiKey = apiKey.trim();
    if (urlChanged) payload.modelUrl = modelUrl.trim();
    try {
      const result = await onSave(payload);
      if (!result.success) {
        setFeedback({ severity: 'error', message: result.error || '保存失败，请稍后重试。' });
        return;
      }
      setShowKey(false);
      setUrlChanged(false);
      setClearRequested(false);
      setFeedback(result.warning
        ? { severity: 'warning', message: result.warning }
        : { severity: 'success', message: clearRequested ? '已清除本机保存的 API Key。' : '设置已保存。' });
    } catch {
      setFeedback({ severity: 'error', message: '保存失败，请稍后重试。' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <ThemeProvider theme={learningTheme}>
      <Dialog
        open={isVisible}
        onClose={() => { if (!saving) onCancel(); }}
        disableEscapeKeyDown={saving}
        fullWidth
        maxWidth="sm"
        aria-labelledby="api-settings-title"
        slotProps={{
          backdrop: { sx: { bgcolor: 'rgba(9, 23, 33, 0.56)', backdropFilter: 'blur(3px)' } },
          paper: { sx: { borderRadius: '20px', maxHeight: 'calc(100% - 48px)', m: 3, overflow: 'hidden', boxShadow: '0 18px 60px rgba(10, 28, 39, 0.28)' } }
        }}
      >
        <Box component="form" onSubmit={handleSave} noValidate sx={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <DialogTitle id="api-settings-title" component="div" sx={{ px: 3, py: 2.5 }}>
            <Stack direction="row" alignItems="center" gap={1.5}>
              <Box sx={{ bgcolor: '#e5f3ef', color: 'primary.main', width: 44, height: 44, borderRadius: 2.5, flexShrink: 0, display: 'grid', placeItems: 'center' }}>
                <KeyOutlined />
              </Box>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="h6" component="h2" sx={{ fontSize: '1.3rem' }}>AI 服务设置</Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>StepFun · 词句解释、语音识别与故事配音</Typography>
              </Box>
              <IconButton aria-label="关闭设置" onClick={onCancel} disabled={saving} size="small" sx={{ alignSelf: 'flex-start' }}><CloseRounded /></IconButton>
            </Stack>
          </DialogTitle>
          <Divider />
          <DialogContent sx={{ px: 3, py: 2.5 }}>
            <Stack spacing={2.5}>
              <Box sx={{ border: '1px solid', borderColor: configured ? '#cce5dc' : 'divider', bgcolor: configured ? '#f2f8f5' : 'background.default', borderRadius: 2.5, p: 1.5 }}>
                <Stack direction="row" alignItems="center" gap={1}>
                  {loading ? <CircularProgress size={20} /> : <CheckCircleOutline color={configured ? 'success' : 'disabled'} />}
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography variant="subtitle2">API 凭证</Typography>
                    <Typography variant="caption" color="text.secondary">{configured ? `来源 · ${sourceLabel}` : loading ? '正在读取本机配置' : readFailed ? '可以重试或重新配置' : '设置后即可使用在线 AI 功能'}</Typography>
                  </Box>
                  <Chip label={statusLabel} size="small" color={configured ? 'success' : readFailed ? 'warning' : 'default'} variant={configured ? 'filled' : 'outlined'} sx={{ flexShrink: 0 }} />
                  <Tooltip title={changed ? '保存或取消修改后再刷新' : '刷新配置状态'}>
                    <span><IconButton size="small" aria-label="刷新配置状态" disabled={busy || changed} onClick={() => { setFeedback(null); void onRefresh(); }}><RefreshRounded fontSize="small" /></IconButton></span>
                  </Tooltip>
                </Stack>
                {readFailed && <Typography variant="body2" color="error" sx={{ mt: 1, overflowWrap: 'anywhere' }}>{storedApiKeyStatus}</Typography>}
                {configured && storedApiKeyStatus !== '已设置' && <Typography variant="body2" color="warning.main" sx={{ mt: 1, overflowWrap: 'anywhere' }}>{storedApiKeyStatus}</Typography>}
              </Box>

              <Box>
                <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
                  <Typography variant="subtitle2" component="label" htmlFor="api-settings-key">API Key</Typography>
                  {canClear && !clearRequested && <Button size="small" color="error" disabled={busy} onClick={() => { setClearRequested(true); setShowKey(false); setFeedback(null); }}>清除密钥</Button>}
                </Stack>
                <TextField
                  id="api-settings-key"
                  fullWidth
                  size="small"
                  type={showKey ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder={configured ? '输入新的 Key 以替换' : '输入 StepFun API Key'}
                  value={apiKey}
                  disabled={busy || clearRequested}
                  onChange={event => { setFeedback(null); onApiKeyChange(event.target.value); }}
                  helperText={clearRequested ? '保存后清除本机密钥。' : '留空保留已有密钥；输入新值可替换。'}
                  slotProps={{
                    htmlInput: { spellCheck: false, autoCapitalize: 'none' },
                    input: { endAdornment: <InputAdornment position="end"><IconButton size="small" onClick={() => setShowKey(value => !value)} disabled={busy || clearRequested || !apiKey} aria-label={showKey ? '隐藏已输入的密钥' : '显示已输入的密钥'}>{showKey ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}</IconButton></InputAdornment> }
                  }}
                />
                {clearRequested && <Alert severity="warning" sx={{ mt: 1.25 }} action={<Button size="small" onClick={() => setClearRequested(false)} disabled={saving}>撤销</Button>}>确认保存后，本机已保存的密钥将被清除。</Alert>}
              </Box>

              <Box>
                <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
                  <Typography variant="subtitle2" component="label" htmlFor="api-settings-url">API 地址</Typography>
                  <Button size="small" onClick={() => changeUrl(DEFAULT_MODEL_URL)} disabled={busy || modelUrl === DEFAULT_MODEL_URL}>恢复默认</Button>
                </Stack>
                <TextField
                  id="api-settings-url"
                  size="small"
                  fullWidth
                  placeholder={DEFAULT_MODEL_URL}
                  value={modelUrl}
                  disabled={busy}
                  error={urlError}
                  onChange={event => changeUrl(event.target.value)}
                  helperText={urlError ? '请输入有效的 HTTP 或 HTTPS 地址。' : `当前来源 · ${sourceLabels[configSource?.modelUrl || ''] || '未知'}`}
                  slotProps={{ htmlInput: { spellCheck: false, autoCapitalize: 'none', autoComplete: 'off' }, input: { sx: { fontSize: '0.83rem' } } }}
                />
              </Box>

              <Stack direction="row" gap={0.75} alignItems="flex-start" sx={{ color: 'text.secondary' }}>
                <LockOutlined sx={{ fontSize: 16, mt: '1px' }} />
                <Typography variant="caption">密钥由本机安全存储管理，已保存的密钥不会再次显示。</Typography>
              </Stack>
              {feedback && <Alert severity={feedback.severity} onClose={() => setFeedback(null)}>{feedback.message}</Alert>}
            </Stack>
          </DialogContent>
          <Divider />
          <DialogActions sx={{ px: 3, py: 1.75, gap: 0.75, bgcolor: '#f8fafb' }}>
            <Button variant="outlined" onClick={onCancel} disabled={saving} sx={{ px: 2 }}>关闭</Button>
            <Button
              type="submit"
              variant="contained"
              color={clearRequested ? 'error' : 'primary'}
              disabled={busy || !changed || urlError}
              startIcon={saving ? <CircularProgress size={16} color="inherit" /> : <SaveOutlined fontSize="small" />}
              sx={{ px: 2.5, minHeight: 36 }}
            >
              {saving ? '正在保存…' : clearRequested ? '确认清除并保存' : '保存设置'}
            </Button>
          </DialogActions>
        </Box>
      </Dialog>
    </ThemeProvider>
  );
};

export default ApiKeySettings;
