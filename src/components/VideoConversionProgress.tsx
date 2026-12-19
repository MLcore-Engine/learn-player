import React, { useState, useEffect } from 'react';
import { LinearProgress, Typography, Box, Paper, Chip } from '@mui/material';
import { styled } from '@mui/material/styles';
import { ipcClient } from '../services/ipcClient';

export interface VideoConversionProgressProps {
  isVisible: boolean;
  videoPath: string;
}

interface ProgressPayload {
  percent?: number;
  timemark?: string;
  inputPath?: string;
  fps?: number | string;
  phase?: 'remux' | 'audio-only' | 'transcode' | 'fallback';
  encoder?: string;
  message?: string;
}

const progressStatus = (data: ProgressPayload): string => {
  if (data.phase === 'fallback') return data.message || '正在回退到兼容的软件转码…';
  if (data.phase === 'remux') return '无损 remux · 保留原始画质和声音';
  if (data.phase === 'audio-only') return '仅转换音频 · 保留原始画面';
  if (data.phase === 'transcode') {
    const mode = data.encoder === 'h264_videotoolbox' ? '硬件转码' : '软件转码';
    return data.fps ? `${mode} · ${data.fps} fps` : `${mode}…`;
  }
  return data.fps ? `转换中 · ${data.fps} fps` : '转换中…';
};

const VideoConversionProgress: React.FC<VideoConversionProgressProps> = ({ isVisible, videoPath }) => {
  const [progress, setProgress] = useState<number | null>(null);
  const [status, setStatus] = useState('准备中…');
  const [timemark, setTimemark] = useState('');

  useEffect(() => {
    if (!isVisible) return undefined;
    setProgress(null);
    setStatus('准备中…');
    setTimemark('');
    return ipcClient.onConversionProgress((...args: unknown[]) => {
      const data = args[0] as ProgressPayload | undefined;
      if (!data || data.inputPath !== videoPath) return;
      setProgress(typeof data.percent === 'number' && Number.isFinite(data.percent)
        ? Math.min(100, Math.max(0, data.percent)) : null);
      setTimemark(data.timemark || '');
      setStatus(progressStatus(data));
    });
  }, [isVisible, videoPath]);

  if (!isVisible) return null;

  return (
    <ProgressOverlay>
      <ProgressContainer elevation={6}>
        <Typography variant="h6" gutterBottom>
          视频格式转换
        </Typography>

        <Box mb={2}>
          <Chip label={videoPath.split(/[/\\]/).pop()} variant="outlined" size="small" sx={{ maxWidth: '100%' }} />
        </Box>

        <Box mb={2}>
          <Typography variant="body2" color="text.secondary" gutterBottom>
            {status}
          </Typography>
          <LinearProgress variant={progress === null ? "indeterminate" : "determinate"} value={progress ?? 0} sx={{ height: 8, borderRadius: 4 }} />
          <Typography variant="caption" color="text.secondary" sx={{ mt: 1 }}>
            {progress === null
              ? (timemark ? `正在处理 · 已处理 ${timemark}` : '正在处理视频')
              : `${Math.round(progress)}% 完成`}
          </Typography>
        </Box>
      </ProgressContainer>
    </ProgressOverlay>
  );
};

const ProgressOverlay = styled(Box)(() => ({
  position: 'fixed',
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
  backgroundColor: 'rgba(0, 0, 0, 0.5)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  zIndex: 9999
}));

const ProgressContainer = styled(Paper)(({ theme }) => ({
  padding: theme.spacing(3),
  minWidth: 400,
  maxWidth: 600,
  textAlign: 'center'
}));

export default VideoConversionProgress;
